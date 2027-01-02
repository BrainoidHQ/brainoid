import {
  cancel,
  chargesOf,
  ensureAccount,
  isPaused,
  leftOf,
  type ProductWork,
  pausedError,
  policyOf,
  type Refusal,
  settle,
  sumByPerson,
} from '@brainoid/account-core';
import {
  isActiveReply,
  type NoteKind,
  type ProjectSummary,
  type Reply,
  type ReplyProblem,
  type ReplyStatus,
} from '@brainoid/notes-contract';
import type { Database, Queryable } from '@brainoid/shared-server';
import { AppError, log } from '@brainoid/shared-server';
import { and, desc, eq, gte, inArray, isNull, lt, ne, not, or, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import { publish } from '../bus.ts';
import type { AskingEnv } from '../env.ts';
import { getNote } from '../notes/notes.ts';
import { isStanding, withAccess } from '../projects/access.ts';
import { agentRuns, notes } from '../schema.ts';
import type { Usage } from './pricing.ts';
import type { Enqueue } from './queue.ts';
import { holdCost, jobOf, PRODUCT, type Use } from './spending.ts';

/** AIが働いた記録と、その始まりと終わり。返事の文章は本文にだけあり、ここには残さない。 */

export type Run = typeof agentRuns.$inferSelect;
/** ノートの中で働いた記録。チャットの答えのほかは、どれもこれになる。 */
export type NoteRun = Run & { noteId: string };
export const isNoteRun = (run: Run): run is NoteRun => run.noteId !== null;

export const DOLLAR = 1_000_000;
/** 1つのプロジェクトと、1人が、同時に頼める仕事の数。ほかの人への返事を、後ろで待たせ続けない。 */
export const ACTIVE_MAX = 5;
const LISTED = 200;
/** 受け持ったサーバーが、生きていると知らせ続ける間隔のゆとり。 */
const LEASE = sql`now() + interval '60 seconds'`;
/** これだけ音沙汰がなければ、もう続きは来ない。 */
const ABANDONED = sql`now() - interval '5 minutes'`;
const ASK_LOCK = 727_002;

export const active = inArray(agentRuns.status, ['waiting', 'writing']);

/** いくつかが同時に始まっても、上限を超えて受け付けないように、1つずつ順に数える。 */
export const lockBudget = (tx: Queryable) =>
  tx.execute(sql`select pg_advisory_xact_lock(${ASK_LOCK})`);

/** 仕事をするノート。 */
export interface Place {
  project: ProjectSummary;
  note: { id: string; title: string; kind: NoteKind };
}

/** 作る記録に、そのまま入れる値。idは、残高の側の記録と同じ番号になる。 */
export type Reserved = Pick<Run, 'id' | 'cost'> & { payerId: string };
/**
 * 費用を引かれる人の分が、残っているか。残っていれば、1回に使ってよい費用を取り置く。なければ、その理由。
 * いま働いているものが終われば足りるだけなら、それが終わるまで'wait'。
 */
export type Budget =
  | { state: 'open'; reserved: Reserved }
  /** pausedは、運営する人が、AIを止めている。 */
  | { state: Refusal | 'paused' };

export async function reserve(
  tx: Queryable,
  env: AskingEnv,
  { payerId, use, isAuto = false, wanted }: ReserveOptions,
): Promise<Budget> {
  if (await isPaused(tx, 'ai')) return { state: 'paused' };
  // 自動で整えている分は数えない。たくさん並んでも、人が頼んだことを待たせない。
  const isAsked = sql`${agentRuns.purpose} is distinct from 'tidy'`;
  const activeCount = await tx.$count(
    agentRuns,
    and(eq(agentRuns.payerId, payerId), active, isAsked),
  );
  if (activeCount >= ACTIVE_MAX) return { state: 'wait' };
  const id = uuidv7();
  const held = await holdCost(tx, env, { runId: id, payerId, use, isAuto, cost: wanted });
  if (held.state === 'total' || (held.state === 'open' && held.isOverTotal)) {
    log.error('AIの、全体での月の上限に達しました');
  }
  if (held.state === 'trial') log.error('AIの、お試しの人を合わせた月の上限に達しました');
  return held.state === 'open'
    ? { state: 'open', reserved: { id, payerId, cost: held.cost } }
    : held;
}

interface ReserveOptions {
  /** 費用を引かれる人。人が頼んだなら、頼んだ人。 */
  payerId: string;
  use: Use;
  /** 人が頼んだのではなく、時刻や、ノートに起きたことで動くか。 */
  isAuto?: boolean;
  /** 1回の上限。100万分の1ドル。残りがこれより少なければ、残りまでにして、どの上限も超えないようにする。 */
  wanted: number;
}

// ---- 聞く ----

export interface AskingDependencies {
  db: Database;
  env: AskingEnv;
  enqueue: Enqueue | null;
}

const NEXT_MONTH = '来月1日から再び利用できます';

const REFUSED: Record<Exclude<Refusal, 'wait' | 'empty'>, string> = {
  trial: `お試し残高で利用できるAIは、全員の利用量の合計が今月の上限に達しました。${NEXT_MONTH}`,
  total: `全員の利用量の合計が今月の上限に達したため、現在AIを利用できません。${NEXT_MONTH}`,
  frozen: 'このアカウントの利用は、運営者が停止しています',
  // 人が頼んだときには起きない。
  auto: 'AIの自動実行が、今月の上限に達しました',
  day: 'AIの自動実行が、今日の上限に達しました',
  reserve: '残高が少ないため、AIの自動実行を停止しています',
};

/** いま新しく頼む仕事に使える、この人の残り。100万分の1ドル。働いているものが先に取っている分は、入らない。 */
export async function leftNow(tx: Queryable, env: AskingEnv, userId: string): Promise<number> {
  await ensureAccount(tx, env, userId);
  return leftOf(tx, policyOf(env), userId);
}

/** 人に頼まれたことを始めてよいか。費用は、頼んだ人から引く。よくなければ、その理由を例外で返す。 */
export async function requireBudget(
  tx: Queryable,
  env: AskingEnv,
  userId: string,
  use: Use,
  /** 1回の上限。残りが少なければ、これより少ない額を返すことがある。 */
  wanted = env.AI_REPLY_USD * DOLLAR,
): Promise<Reserved> {
  const budget = await reserve(tx, env, { payerId: userId, use, wanted });
  if (budget.state === 'open') return budget.reserved;
  if (budget.state === 'paused') throw pausedError('ai');
  if (budget.state === 'wait') {
    throw new AppError('ai_busy', '実行中のAIの処理が終わってから、もう一度試してください');
  }
  if (budget.state === 'empty') {
    throw new AppError(
      'ai_limit',
      env.AI_YEN_PER_USD
        ? 'AIの残高が足りません。ノートはこのまま書き続けられます'
        : `今月のAI利用枠を使い切りました。${NEXT_MONTH}`,
    );
  }
  throw new AppError('ai_limit', REFUSED[budget.state]);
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
  throw new AppError('ai_busy', '実行中のAIの処理が終わってから、もう一度試してください');
}

/** 作った仕事を、働く側に渡す。渡せなければ、費用をかけずに終わったことにする。 */
export async function handOver(db: Database, enqueue: Enqueue, run: Run): Promise<void> {
  try {
    await enqueue(run);
  } catch (err) {
    log.error({ err, runId: run.id }, 'AIの処理を登録できませんでした');
    await finishRun(db, run, { status: 'failed', problem: 'unavailable', cost: 0 });
    throw new AppError(
      'ai_unavailable',
      'AIに接続できません。しばらく待ってから、もう一度試してください',
    );
  }
}

/** 頼んだノートと、働いているエージェントのノートを開いている人に知らせる。 */
export async function announce(
  db: Queryable,
  { noteId, agentId, purpose }: Pick<Run, 'noteId' | 'agentId'> & Partial<Pick<Run, 'purpose'>>,
): Promise<void> {
  // 頼んだ人だけのものは、ほかの人の画面を動かさない。議事録は、みんなで待つ。
  if (purpose && purpose !== 'minutes') return;
  for (const id of new Set([noteId, agentId])) {
    if (id) await publish(db, { type: 'replies', noteId: id });
  }
}

export const toReply = (
  run: Run,
  agent: string | null,
  reads: Reply['reads'],
  yen: number | null,
): Reply => ({
  id: run.id,
  question: run.question,
  agent,
  status: run.status,
  problem: run.problem,
  reads,
  yen,
});

/** いまもあるノートの、IDとタイトル。 */
export async function titlesOf(
  db: Queryable,
  noteIds: readonly string[],
): Promise<Map<string, string>> {
  const ids = [...new Set(noteIds)];
  if (!ids.length) return new Map();
  const rows = await db
    .select({ id: notes.id, title: notes.title })
    .from(notes)
    .where(and(inArray(notes.id, ids), isNull(notes.deletedAt)));
  return new Map(rows.map((note) => [note.id, note.title]));
}

export async function listReplies(
  db: Database,
  project: ProjectSummary,
  userId: string,
  noteId: string,
): Promise<Reply[]> {
  await getNote(db, project, noteId);
  await giveUpAbandoned(db);
  const runs = await db
    .select()
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.noteId, noteId),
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
  const charges = await chargesOf(
    db,
    userId,
    PRODUCT,
    runs.map(({ id }) => id),
  );
  return runs.map((run) =>
    toReply(
      run,
      titles.get(run.agentId ?? '') ?? null,
      run.reads.flatMap((id) => {
        const title = titles.get(id);
        return title === undefined ? [] : [{ id, title }];
      }),
      charges.get(run.id) ?? null,
    ),
  );
}

/** 書くのをやめてもらう。もう終わっていれば、何もしない。 */
export async function stopReply(
  db: Database,
  project: ProjectSummary,
  userId: string,
  noteId: string,
  runId: string,
): Promise<void> {
  await withAccess(db, project, userId, async (tx) => {
    const [run] = await tx
      .update(agentRuns)
      .set({ stopRequested: true })
      .where(
        and(
          eq(agentRuns.id, runId),
          eq(agentRuns.projectId, project.id),
          eq(agentRuns.noteId, noteId),
          // 頼んだ人にだけ見せるものは、ほかの人には止めさせない。
          isNull(agentRuns.purpose),
        ),
      )
      .returning();
    if (!run) throw new AppError('not_found', 'この返事は見つかりません');
  });
}

/** 受け持ったサーバーが消えたままの仕事を、終わったことにする。頼んだ人からは、費用を引かない。 */
export async function giveUpAbandoned(db: Queryable): Promise<void> {
  await db.transaction(async (tx) => {
    const abandoned = await tx
      .update(agentRuns)
      .set({ status: 'failed', problem: 'interrupted', finishedAt: new Date() })
      .where(and(active, lt(agentRuns.leaseUntil, ABANDONED)))
      .returning({ id: agentRuns.id });
    for (const { id } of abandoned) await settle(tx, jobOf(id), null, { isWaived: true });
  });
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

/** まだ書いていると知らせ、やめるように頼まれていないかを見る。頼んだ人や承認した人が外れていれば、やめる。 */
export async function renewRun(db: Database, runId: string): Promise<{ stopRequested: boolean }> {
  const [run] = await db
    .update(agentRuns)
    .set({
      leaseUntil: LEASE,
      stopRequested: sql`${agentRuns.stopRequested} or not ${isStanding(runId)}`,
    })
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
  /** わからなければ省く。費用の記録は1回の上限のままになるが、頼んだ人からは引かない。 */
  cost?: number;
  usage?: Usage;
  model?: string;
  summary?: string;
  /** 指示を確かめただけなら、その結果。 */
  checked?: Run['checked'];
}

/** 返事やエージェントの仕事が、時間の上限を超えた。 */
export class TooLong extends Error {}

/** こちらの不具合か、AIのサービスの都合で失敗した。途中まで書けていても、費用を引かない。 */
const OUR_FAULTS: readonly (ReplyProblem | null)[] = ['busy', 'unavailable', 'interrupted'];

/** 終わったことと、かかった費用を残す。もう終わっていれば、何もしない。 */
export async function finishRun(db: Queryable, run: Run, result: RunResult): Promise<void> {
  const { status, problem = null, cost } = result;
  await db.transaction(async (tx) => {
    if (!(await close(tx, run, result))) return;
    if (cost === 0) await cancel(tx, jobOf(run.id));
    else {
      const isWaived = cost === undefined || (status === 'failed' && OUR_FAULTS.includes(problem));
      await settle(tx, jobOf(run.id), cost ?? null, { isWaived });
    }
  });
  await announce(db, run);
}

async function close(
  tx: Queryable,
  run: Run,
  { status, problem = null, cost, usage, model, summary, checked }: RunResult,
): Promise<boolean> {
  const closed = await tx
    .update(agentRuns)
    .set({
      status,
      problem,
      finishedAt: new Date(),
      ...(cost === undefined ? {} : { cost }),
      ...(model ? { model } : {}),
      ...(summary ? { summary } : {}),
      ...(checked ? { checked } : {}),
      ...(usage
        ? {
            inputTokens: usage.input + usage.cacheWrite + usage.cacheRead,
            outputTokens: usage.output,
            searches: usage.searches,
          }
        : {}),
    })
    .where(and(eq(agentRuns.id, run.id), active))
    .returning({ id: agentRuns.id });
  return closed.length > 0;
}

// ---- 利用者ごと ----

/** 使った費用を、人ごとに合わせる。働いている途中のものは、先に取った上限の分なので、数えない。 */
export const aiUsage: ProductWork['aiUsage'] = (db, days) =>
  sumByPerson(db, agentRuns, {
    userId: agentRuns.payerId,
    amount: agentRuns.cost,
    where: and(gte(agentRuns.createdAt, sql`now() - make_interval(days => ${days})`), not(active)),
  });

/** この人が頼んだか、費用を払うか、承認した仕事を、やめさせる。 */
export const stopWork: ProductWork['stopWork'] = async (tx, userId) => {
  await tx
    .update(agentRuns)
    .set({ stopRequested: true })
    .where(
      and(
        active,
        or(
          eq(agentRuns.userId, userId),
          eq(agentRuns.payerId, userId),
          eq(agentRuns.approvedBy, userId),
        ),
      ),
    );
};
