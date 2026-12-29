import {
  type AiUsage,
  isActiveReply,
  type ProjectSummary,
  type Reply,
  type ReplyProblem,
  type ReplyStatus,
} from '@brainoid/contract';
import { and, desc, eq, inArray, isNull, lt, ne, type SQL, sql } from 'drizzle-orm';
import { publish } from '../bus.ts';
import type { Database, Queryable } from '../db/client.ts';
import { agentRuns, pages } from '../db/schema.ts';
import type { AskingEnv } from '../env.ts';
import { AppError } from '../http/errors.ts';
import { log } from '../log.ts';
import { getPage } from '../pages/pages.ts';
import type { Usage } from './pricing.ts';
import type { Enqueue } from './queue.ts';

/** AIが働いた記録と、費用の上限。返事の文章は本文にだけあり、ここには残さない。 */

export type Run = typeof agentRuns.$inferSelect;
/** ページの中で働いた記録。チャットの答えのほかは、どれもこれになる。 */
export type PageRun = Run & { pageId: string };
export const isPageRun = (run: Run): run is PageRun => run.pageId !== null;

export const DOLLAR = 1_000_000;
/** 1つのプロジェクトで、同時に書ける返事の数。 */
export const ACTIVE_MAX = 5;
const LISTED = 200;
/** 受け持ったサーバーが、生きていると知らせ続ける間隔のゆとり。 */
const LEASE = sql`now() + interval '60 seconds'`;
/** これだけ音沙汰がなければ、もう続きは来ない。 */
const ABANDONED = sql`now() - interval '5 minutes'`;
const ASK_LOCK = 727_002;

export const active = inArray(agentRuns.status, ['waiting', 'writing']);
/** 上限は、日本時間の月の初めに戻る。 */
const monthStart = sql`date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo'`;
const dayStart = sql`date_trunc('day', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo'`;

/** AIの返事と、エージェントの仕事は、別に数える。片方が使い切っても、もう片方は使える。 */
const byKind = {
  replies: sql`and agent_id is null`,
  agents: sql`and agent_id is not null`,
  both: sql``,
};

async function spentSince(
  db: Queryable,
  since: SQL,
  kind: keyof typeof byKind,
  projectId: string | null,
): Promise<number> {
  const inProject = projectId ? sql`and project_id = ${projectId}` : sql``;
  const { rows } = await db.execute<{ spent: string }>(sql`
    select coalesce(sum(cost), 0) as spent from ${agentRuns}
    where created_at >= ${since} ${inProject} ${byKind[kind]}
  `);
  return Number(rows[0]?.spent ?? 0);
}

/** いくつかが同時に始まっても、上限を超えて受け付けないように、1つずつ順に数える。 */
export const lockBudget = (tx: Queryable) =>
  tx.execute(sql`select pg_advisory_xact_lock(${ASK_LOCK})`);

async function isTotalSpent(tx: Queryable, env: AskingEnv): Promise<boolean> {
  if ((await spentSince(tx, monthStart, 'both', null)) < env.AI_TOTAL_MONTHLY_USD * DOLLAR) {
    return false;
  }
  log.error('AIの、全体での月の上限に達しました');
  return true;
}

/**
 * エージェントを働かせてよいか。1日、月、全体の月の、どれかの上限に達していれば'spent'。
 * いま働いているものが先に取っている分で足りないだけなら、それが終わるまで'wait'。
 */
export async function agentBudget(
  tx: Queryable,
  env: AskingEnv,
  projectId: string,
): Promise<'open' | 'wait' | 'spent'> {
  const { rows } = await tx.execute<{ reserved: string }>(sql`
    select coalesce(sum(cost), 0) as reserved from ${agentRuns}
    where project_id = ${projectId} and agent_id is not null and ${active}
  `);
  const reserved = Number(rows[0]?.reserved ?? 0);
  const limits = [
    [dayStart, env.AI_AGENT_DAILY_USD],
    [monthStart, env.AI_AGENT_MONTHLY_USD],
  ] as const;
  let isFull = false;
  for (const [since, dollars] of limits) {
    const spent = await spentSince(tx, since, 'agents', projectId);
    if (spent - reserved >= dollars * DOLLAR) return 'spent';
    isFull ||= spent >= dollars * DOLLAR;
  }
  if (await isTotalSpent(tx, env)) return 'spent';
  return isFull ? 'wait' : 'open';
}

export async function getUsage(
  db: Queryable,
  project: ProjectSummary,
  env: AskingEnv,
): Promise<AiUsage> {
  const share = async (kind: 'replies' | 'agents', dollars: number) => {
    const spent = await spentSince(db, monthStart, kind, project.id);
    return dollars > 0 ? Math.min(1, spent / (dollars * DOLLAR)) : 1;
  };
  const { rows } = await db.execute<{ at: Date }>(
    sql`select (date_trunc('month', now() at time zone 'Asia/Tokyo') + interval '1 month') at time zone 'Asia/Tokyo' as at`,
  );
  return {
    used: await share('replies', env.AI_PROJECT_MONTHLY_USD),
    usedByAgents: await share('agents', env.AI_AGENT_MONTHLY_USD),
    resetsAt: new Date(rows[0]?.at ?? 0).toISOString(),
  };
}

// ---- 聞く ----

export interface AskingDependencies {
  db: Database;
  env: AskingEnv;
  enqueue: Enqueue | null;
}

export async function requireBudget(
  tx: Queryable,
  env: AskingEnv,
  projectId: string,
): Promise<void> {
  const spent = await spentSince(tx, monthStart, 'replies', projectId);
  if (spent >= env.AI_PROJECT_MONTHLY_USD * DOLLAR) {
    throw new AppError('ai_limit', '今月のAIの上限に達しました。来月の1日から、また聞けます');
  }
  if (await isTotalSpent(tx, env)) {
    throw new AppError('ai_limit', 'いまはAIを使えません。来月の1日から、また聞けます');
  }
}

export async function requireAgentBudget(
  tx: Queryable,
  env: AskingEnv,
  projectId: string,
): Promise<void> {
  const budget = await agentBudget(tx, env, projectId);
  if (budget === 'spent') {
    throw new AppError('ai_limit', 'エージェントに使える費用の上限に達しています');
  }
  if (budget === 'wait') {
    throw new AppError('ai_busy', '実行中のエージェントが終わってから、もう一度試してください');
  }
}

/**
 * AIに頼んだ仕事のうち、まだ終わっていないもの。エージェントの予定の仕事と、指示の確かめは入らない。
 * 同時に頼める数を超えていれば断るために、費用を数える前に呼ぶ。
 */
export const listActive = (tx: Queryable, projectId: string): Promise<Run[]> =>
  tx
    .select()
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.projectId, projectId),
        ne(agentRuns.question, ''),
        isNull(agentRuns.checked),
        active,
      ),
    );

export function requireRoom(current: readonly Run[]): void {
  if (current.length < ACTIVE_MAX) return;
  throw new AppError('ai_busy', 'AIがいま書いているものが終わってから、もう一度試してください');
}

/** 作った仕事を、働く側に渡す。渡せなければ、費用をかけずに終わったことにする。 */
export async function handOver(db: Database, enqueue: Enqueue, run: Run): Promise<void> {
  try {
    await enqueue(run);
  } catch (err) {
    log.error({ err, runId: run.id }, 'AIの仕事を渡せませんでした');
    await finishRun(db, run, { status: 'failed', problem: 'unavailable', cost: 0 });
    throw new AppError(
      'ai_unavailable',
      'AIにつながりません。少し待ってから、もう一度試してください',
    );
  }
}

/** 頼んだページと、働いているエージェントのページを開いている人に知らせる。 */
export async function announce(
  db: Queryable,
  { pageId, agentId, purpose }: Pick<Run, 'pageId' | 'agentId'> & Partial<Pick<Run, 'purpose'>>,
): Promise<void> {
  // 頼んだ人だけのものは、ほかの人の画面を動かさない。
  if (purpose) return;
  for (const id of new Set([pageId, agentId])) {
    if (id) await publish(db, { type: 'replies', pageId: id });
  }
}

export const toReply = (run: Run, agent: string | null, reads: Reply['reads']): Reply => ({
  id: run.id,
  question: run.question,
  agent,
  status: run.status,
  problem: run.problem,
  reads,
});

/** いまもあるページの、IDとタイトル。 */
export async function titlesOf(
  db: Queryable,
  pageIds: readonly string[],
): Promise<Map<string, string>> {
  const ids = [...new Set(pageIds)];
  if (!ids.length) return new Map();
  const rows = await db
    .select({ id: pages.id, title: pages.title })
    .from(pages)
    .where(and(inArray(pages.id, ids), isNull(pages.deletedAt)));
  return new Map(rows.map((page) => [page.id, page.title]));
}

export async function listReplies(
  db: Database,
  project: ProjectSummary,
  pageId: string,
): Promise<Reply[]> {
  await getPage(db, project, pageId);
  await giveUpAbandoned(db);
  const runs = await db
    .select()
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.pageId, pageId),
        ne(agentRuns.question, ''),
        isNull(agentRuns.checked),
        isNull(agentRuns.purpose),
      ),
    )
    .orderBy(desc(agentRuns.createdAt))
    .limit(LISTED);
  const titles = await titlesOf(
    db,
    runs.flatMap((run) => [...run.reads, ...(run.agentId ? [run.agentId] : [])]),
  );
  return runs.map((run) =>
    toReply(
      run,
      titles.get(run.agentId ?? '') ?? null,
      run.reads.flatMap((id) => {
        const title = titles.get(id);
        return title === undefined ? [] : [{ id, title }];
      }),
    ),
  );
}

/** 書くのをやめてもらう。もう終わっていれば、何もしない。 */
export async function stopReply(
  db: Database,
  project: ProjectSummary,
  pageId: string,
  runId: string,
): Promise<void> {
  const [run] = await db
    .update(agentRuns)
    .set({ stopRequested: true })
    .where(
      and(
        eq(agentRuns.id, runId),
        eq(agentRuns.projectId, project.id),
        eq(agentRuns.pageId, pageId),
      ),
    )
    .returning();
  if (!run) throw new AppError('not_found', 'この返事は見つかりません');
}

/** 受け持ったサーバーが消えたままの仕事を、終わったことにする。費用は、上限の分を使ったとみなす。 */
export async function giveUpAbandoned(db: Queryable): Promise<void> {
  await db
    .update(agentRuns)
    .set({ status: 'failed', problem: 'interrupted', finishedAt: new Date() })
    .where(and(active, lt(agentRuns.leaseUntil, ABANDONED)));
}

// ---- 働く側 ----

const ATTEMPTS_MAX = 3;

/** 仕事を受け持つ。ほかのサーバーが受け持っていれば'taken'、もう終わっていればnull。 */
export async function claimRun(db: Database, runId: string): Promise<Run | 'taken' | null> {
  return db.transaction(async (tx) => {
    const [run] = await tx.select().from(agentRuns).where(eq(agentRuns.id, runId)).for('update');
    if (!run || !isActiveReply(run)) return null;
    if (run.status === 'writing' && run.leaseUntil > new Date()) return 'taken';
    if (run.attempts >= ATTEMPTS_MAX) {
      await finishRun(tx, run, { status: 'failed', problem: 'interrupted' });
      return null;
    }
    const [claimed] = await tx
      .update(agentRuns)
      .set({ status: 'writing', attempts: run.attempts + 1, leaseUntil: LEASE })
      .where(eq(agentRuns.id, runId))
      .returning();
    await announce(tx, run);
    return claimed as Run;
  });
}

/** まだ書いていると知らせ、やめるように頼まれていないかを見る。 */
export async function renewRun(db: Database, runId: string): Promise<{ stopRequested: boolean }> {
  const [run] = await db
    .update(agentRuns)
    .set({ leaseUntil: LEASE })
    .where(and(eq(agentRuns.id, runId), active))
    .returning({ stopRequested: agentRuns.stopRequested });
  return run ?? { stopRequested: true };
}

/** 途中で投げ出すときに呼ぶ。待たずに、ほかのサーバーが受け持てるようになる。 */
export async function releaseRun(db: Database, runId: string): Promise<void> {
  await db
    .update(agentRuns)
    .set({ leaseUntil: new Date() })
    .where(and(eq(agentRuns.id, runId), active));
}

export async function recordReads(db: Database, run: Run, reads: readonly string[]): Promise<void> {
  await db
    .update(agentRuns)
    .set({ reads: [...reads] })
    .where(eq(agentRuns.id, run.id));
  await announce(db, run);
}

export interface RunResult {
  status: Exclude<ReplyStatus, 'waiting' | 'writing'>;
  problem?: ReplyProblem | null;
  /** わからなければ省く。先に取っておいた、1回の上限のままになる。 */
  cost?: number;
  usage?: Usage;
  model?: string;
  note?: string;
  /** 指示を確かめただけなら、その結果。 */
  checked?: Run['checked'];
}

/** 返事やエージェントの仕事が、時間の上限を超えた。 */
export class TooLong extends Error {}

export async function finishRun(
  db: Queryable,
  run: Run,
  { status, problem = null, cost, usage, model, note, checked }: RunResult,
): Promise<void> {
  await db
    .update(agentRuns)
    .set({
      status,
      problem,
      finishedAt: new Date(),
      ...(cost === undefined ? {} : { cost }),
      ...(model ? { model } : {}),
      ...(note ? { note } : {}),
      ...(checked ? { checked } : {}),
      ...(usage
        ? {
            inputTokens: usage.input + usage.cacheWrite + usage.cacheRead,
            outputTokens: usage.output,
            searches: usage.searches,
          }
        : {}),
    })
    .where(and(eq(agentRuns.id, run.id), active));
  await announce(db, run);
}
