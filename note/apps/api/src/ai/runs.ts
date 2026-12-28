import {
  type AiUsage,
  isActiveReply,
  type ProjectSummary,
  type Reply,
  type ReplyProblem,
  type ReplyStatus,
} from '@brainoid/contract';
import { readAsked } from '@brainoid/document/server';
import { and, desc, eq, inArray, lt, ne, type SQL, sql } from 'drizzle-orm';
import { publish } from '../bus.ts';
import type { Database, Queryable } from '../db/client.ts';
import { agentRuns, pages } from '../db/schema.ts';
import type { AskingEnv } from '../env.ts';
import { AppError } from '../http/errors.ts';
import { log } from '../log.ts';
import { loadDocument } from '../pages/content.ts';
import { getPage } from '../pages/pages.ts';
import type { Usage } from './pricing.ts';
import type { Enqueue } from './queue.ts';

/** AIが働いた記録と、費用の上限。返事の文章は本文にだけあり、ここには残さない。 */

export type Run = typeof agentRuns.$inferSelect;

export const DOLLAR = 1_000_000;
/** 1つのプロジェクトで、同時に書ける返事の数。 */
const ACTIVE_MAX = 5;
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

/** 質問への返事と、エージェントの仕事は、別に数える。片方が使い切っても、もう片方は使える。 */
export const isAgentRun = (run: Pick<Run, 'question'>) => run.question === '';
const byKind = {
  replies: sql`and question <> ''`,
  agents: sql`and question = ''`,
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
    where project_id = ${projectId} and question = '' and ${active}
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

/** 質問の行に、返事を頼む。同じ質問の返事を書いている途中なら、その返事を返す。 */
export async function askForReply(
  { db, env, enqueue }: AskingDependencies,
  project: ProjectSummary,
  userId: string,
  pageId: string,
  question: string,
): Promise<Reply> {
  if (!enqueue || !project.ai) {
    throw new AppError('ai_unavailable', 'このプロジェクトでは、AIを使わない設定になっています');
  }
  await getPage(db, project, pageId);
  const { document, seq } = await loadDocument(db, pageId);
  const asked = seq > 0 ? readAsked(document.encode(), question) : null;
  document.destroy();
  if (!asked || asked.question < 0) {
    throw new AppError('not_found', '質問の行が見つかりません。消えていないか確かめてください');
  }

  const { run, isNew } = await db.transaction(async (tx) => {
    await lockBudget(tx);
    await giveUpAbandoned(tx);
    const current = await tx
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.projectId, project.id), ne(agentRuns.question, ''), active));
    const same = current.find((one) => one.pageId === pageId && one.question === question);
    if (same) return { run: same, isNew: false };
    if (current.length >= ACTIVE_MAX) {
      throw new AppError('ai_busy', 'いま書いている返事が終わってから、もう一度聞いてください');
    }
    const spent = await spentSince(tx, monthStart, 'replies', project.id);
    if (spent >= env.AI_PROJECT_MONTHLY_USD * DOLLAR) {
      throw new AppError('ai_limit', '今月のAIの上限に達しました。来月の1日から、また聞けます');
    }
    if (await isTotalSpent(tx, env)) {
      throw new AppError('ai_limit', 'いまはAIを使えません。来月の1日から、また聞けます');
    }
    const [created] = await tx
      .insert(agentRuns)
      .values({ projectId: project.id, pageId, userId, question, cost: env.AI_REPLY_USD * DOLLAR })
      .returning();
    return { run: created as Run, isNew: true };
  });

  if (isNew) {
    try {
      await enqueue(run);
    } catch (err) {
      log.error({ err, runId: run.id }, 'AIの仕事を渡せませんでした');
      await finishRun(db, run, { status: 'failed', problem: 'unavailable', cost: 0 });
      throw new AppError(
        'ai_unavailable',
        'AIにつながりません。少し待ってから、もう一度聞いてください',
      );
    }
    await announce(db, run);
  }
  return toReply(run, []);
}

export const announce = (db: Queryable, run: Pick<Run, 'pageId'>) =>
  publish(db, { type: 'replies', pageId: run.pageId });

const toReply = (run: Run, reads: Reply['reads']): Reply => ({
  id: run.id,
  question: run.question,
  status: run.status,
  problem: run.problem,
  reads,
});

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
    .where(and(eq(agentRuns.pageId, pageId), ne(agentRuns.question, '')))
    .orderBy(desc(agentRuns.createdAt))
    .limit(LISTED);
  const ids = [...new Set(runs.flatMap((run) => run.reads))];
  const titles = new Map(
    ids.length
      ? (
          await db
            .select({ id: pages.id, title: pages.title })
            .from(pages)
            .where(and(inArray(pages.id, ids), sql`${pages.deletedAt} is null`))
        ).map((page) => [page.id, page.title])
      : [],
  );
  return runs.map((run) =>
    toReply(
      run,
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
}

/** 返事やエージェントの仕事が、時間の上限を超えた。 */
export class TooLong extends Error {}

export async function finishRun(
  db: Queryable,
  run: Pick<Run, 'id' | 'pageId'>,
  { status, problem = null, cost, usage, model, note }: RunResult,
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
