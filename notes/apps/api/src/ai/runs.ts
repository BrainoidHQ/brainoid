import {
  type AccountPlan,
  isActiveReply,
  type PaymentState,
  PLAN_NAMES,
  type Plan,
  type ProjectSummary,
  type Reply,
  type ReplyProblem,
  type ReplyStatus,
} from '@brainoid/contract';
import { and, desc, eq, inArray, isNull, lt, ne, type SQLWrapper, sql } from 'drizzle-orm';
import { publish } from '../bus.ts';
import type { Database, Queryable } from '../db/client.ts';
import { agentRuns, cardPayments, notes, planGrants, users, withdrawnCosts } from '../db/schema.ts';
import type { AskingEnv } from '../env.ts';
import { AppError } from '../http/errors.ts';
import { log } from '../log.ts';
import { getNote } from '../notes/notes.ts';
import { isGoing, isUsingPaid, paidStateOf, paymentOf, planOf } from '../plans/plans.ts';
import { isStanding, withAccess } from '../projects/access.ts';
import type { Usage } from './pricing.ts';
import type { Enqueue } from './queue.ts';

/** AIが働いた記録と、費用の上限。返事の文章は本文にだけあり、ここには残さない。 */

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
/** 全体の上限と、カードで払っていない人の上限は、日本時間の月の初めに戻る。 */
export const monthStart = sql`date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo'`;
/**
 * 1人が使った分を、いつから数えるか。カードで払っている人は、払い終えた1か月の始まり。ほかの人は、月の初め。
 * 次に払う日を過ぎれば、Stripeからの知らせを待たずに、次の1か月に移る。
 */
export const usageStart = (userId: SQLWrapper | string) => sql`coalesce((
  select case when ${cardPayments.state} = 'renewing' and ${cardPayments.at} <= now()
    then ${cardPayments.at} else ${cardPayments.since} end
  from ${cardPayments} where ${isUsingPaid(userId)}
), ${monthStart})`;
const dayStart = sql`date_trunc('day', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo'`;

/** ある人が使った分。monthは、usageStartから数える1か月。Heldは、いま働いているものが、1回の上限まで先に取っている分。 */
interface Spending {
  month: number;
  monthHeld: number;
  /** いま働いているものの数。 */
  activeCount: number;
  /** エージェントが、今日使った分。 */
  day: number;
  dayHeld: number;
}

/** だれが使ったかを、退会したあとも見分けるための文字。ログインの番号そのものは残さない。 */
export const payerHash = sql`encode(sha256(convert_to(${users.authUid}, 'UTF8')), 'hex')`;

async function spendingOf(db: Queryable, payerId: string): Promise<Spending> {
  const start = sql`(select start from period)`;
  const isThisMonth = sql`created_at >= ${start}`;
  const isToday = sql`agent_id is not null and created_at >= ${dayStart}`;
  // 退会して登録し直した人には、退会する前に使った分も数える。
  const before = sql`(
    select coalesce(sum(${withdrawnCosts.cost}), 0) from ${withdrawnCosts}
    join ${users} on ${withdrawnCosts.payerHash} = ${payerHash}
    where ${users.id} = ${payerId} and ${withdrawnCosts.createdAt} >= ${start}
  )`;
  const { rows } = await db.execute<Record<keyof Spending, string>>(sql`
    with period as (select ${usageStart(payerId)} as start)
    select
      coalesce(sum(cost) filter (where ${isThisMonth}), 0) + ${before} as "month",
      coalesce(sum(cost) filter (where ${isThisMonth} and ${active}), 0) as "monthHeld",
      count(*) filter (where ${active}) as "activeCount",
      coalesce(sum(cost) filter (where ${isToday}), 0) as "day",
      coalesce(sum(cost) filter (where ${isToday} and ${active}), 0) as "dayHeld"
    from ${agentRuns}
    where payer_id = ${payerId} and created_at >= least(${start}, ${dayStart})
  `);
  const { month = 0, monthHeld = 0, activeCount = 0, day = 0, dayHeld = 0 } = rows[0] ?? {};
  return {
    month: Number(month),
    monthHeld: Number(monthHeld),
    activeCount: Number(activeCount),
    day: Number(day),
    dayHeld: Number(dayHeld),
  };
}

interface ForAll {
  total: number;
  free: number;
}

/** いくつかが同時に始まっても、上限を超えて受け付けないように、1つずつ順に数える。 */
export const lockBudget = (tx: Queryable) =>
  tx.execute(sql`select pg_advisory_xact_lock(${ASK_LOCK})`);

/** 全員を合わせた分の残り。無料プランの人には、無料プランの人だけを合わせた上限もある。 */
async function leftForAll(tx: Queryable, env: AskingEnv, plan: Plan): Promise<ForAll> {
  const isPaying = sql`exists (
    select 1 from ${planGrants} where ${planGrants.userId} = ${agentRuns.payerId} and ${isGoing()}
  )`;
  const { rows } = await tx.execute<{ total: string; free: string }>(sql`
    select coalesce(sum(cost), 0) as total, coalesce(sum(cost) filter (where is_free), 0) as free
    from (
      select ${agentRuns.cost} as cost, not ${isPaying} as is_free
      from ${agentRuns} where ${agentRuns.createdAt} >= ${monthStart}
      union all
      select ${withdrawnCosts.cost}, true from ${withdrawnCosts}
      where ${withdrawnCosts.isErased} and ${withdrawnCosts.createdAt} >= ${monthStart}
    ) as spent
  `);
  const { total = 0, free = 0 } = rows[0] ?? {};
  return {
    total: env.AI_TOTAL_MONTHLY_USD * DOLLAR - Number(total),
    free:
      plan === 'ai'
        ? Number.POSITIVE_INFINITY
        : env.AI_FREE_TOTAL_MONTHLY_USD * DOLLAR - Number(free),
  };
}

const monthlyLimit = (env: AskingEnv, plan: Plan) =>
  (plan === 'ai' ? env.AI_PLAN_MONTHLY_USD : env.AI_FREE_MONTHLY_USD) * DOLLAR;

/**
 * 1回の上限の、この割合も残っていなければ、使い切ったとみなす。
 * 始めても、読める量も書ける量も足りず、費用だけがかかる。
 */
const LEAST_SHARE = 0.2;

/**
 * 費用を引かれる人の分が、残っているか。残っていれば、1回に使ってよい費用。なければ、どの上限に達したか。
 * いま働いているものが先に取っている分で足りないだけなら、それが終わるまで'wait'。
 */
export type Budget =
  { state: 'open'; cost: number } | { state: 'wait' | 'month' | 'day' | 'total' | 'free' };

async function budgetOf(
  tx: Queryable,
  env: AskingEnv,
  payerId: string,
  plan: Plan,
  isAgent: boolean,
  /** 1回の上限。残りがこれより少なければ、残りまでにして、どの上限も超えないようにする。 */
  cost: number,
): Promise<Budget> {
  const isShort = (left: number) => left <= 0 || left < cost * LEAST_SHARE;
  const { month, monthHeld, activeCount, day, dayHeld } = await spendingOf(tx, payerId);
  const inMonth = monthlyLimit(env, plan);
  const inDay = isAgent ? env.AI_AGENT_DAILY_USD * DOLLAR : Number.POSITIVE_INFINITY;
  if (isShort(inMonth - month + monthHeld)) return { state: 'month' };
  if (isShort(inDay - day + dayHeld)) return { state: 'day' };
  const forAll = await leftForAll(tx, env, plan);
  if (isShort(forAll.total)) {
    log.error('AIの、全体での月の上限に達しました');
    return { state: 'total' };
  }
  if (isShort(forAll.free)) {
    log.error('AIの、無料プランの人を合わせた月の上限に達しました');
    return { state: 'free' };
  }
  const own = Math.min(inMonth - month, inDay - day);
  if (isShort(own) || activeCount >= ACTIVE_MAX) return { state: 'wait' };
  return { state: 'open', cost: Math.floor(Math.min(cost, own, forAll.total, forAll.free)) };
}

/** エージェントを働かせてよいか。費用は、承認した人から引く。 */
export async function agentBudget(
  tx: Queryable,
  env: AskingEnv,
  approvedBy: string,
): Promise<Budget> {
  const { plan } = await planOf(tx, approvedBy);
  return budgetOf(tx, env, approvedBy, plan, true, env.AI_AGENT_RUN_USD * DOLLAR);
}

/** 本人に見せる、プランとAIの残り。働いている途中の分は、使った量が決まるまで数えない。 */
export async function getAccountPlan(
  db: Queryable,
  env: AskingEnv,
  userId: string,
): Promise<AccountPlan> {
  const { plan, endsAt } = await planOf(db, userId);
  const { payment, hasReceipts } = await paymentOf(db, userId);
  const paidState = await paidStateOf(db, userId);
  const { month, monthHeld } = await spendingOf(db, userId);
  const limit = monthlyLimit(env, plan);
  const { rows } = await db.execute<{ at: Date }>(
    sql`select (date_trunc('month', now() at time zone 'Asia/Tokyo') + interval '1 month') at time zone 'Asia/Tokyo' as at`,
  );
  const nextMonth = new Date(rows[0]?.at ?? 0).toISOString();
  return {
    plan,
    endsAt: payment?.state === 'renewing' ? null : (endsAt?.toISOString() ?? null),
    payment,
    hasReceipts,
    used: limit > 0 ? Math.min(1, (month - monthHeld) / limit) : 1,
    // 解約した人と、引き落とせなかった人には、次の1か月が来るとは限らない。
    resetsAt: paidState ? (paidState === 'renewing' && payment ? payment.at : null) : nextMonth,
  };
}

// ---- 聞く ----

export interface AskingDependencies {
  db: Database;
  env: AskingEnv;
  enqueue: Enqueue | null;
}

const NEXT_MONTH = '来月の1日から、また使えます';
const NEXT_PAID: Record<PaymentState, string> = {
  renewing: '。次の引き落としの日から、また使えます',
  canceling: '',
  failing: '。カードで払えると、また使えます',
};

/** 自分の分を使い切った人に見せる。支払いの様子がわかるので、ほかの人には見せない。 */
async function monthSpent(
  tx: Queryable,
  env: AskingEnv,
  userId: string,
  plan: Plan,
): Promise<string> {
  if (monthlyLimit(env, plan) <= 0) return `AIは、${PLAN_NAMES.ai}で使えます`;
  const paidState = await paidStateOf(tx, userId);
  if (paidState) return `${PLAN_NAMES.ai}で使えるAIの分を、使い切りました${NEXT_PAID[paidState]}`;
  return plan === 'ai'
    ? `今月使えるAIの分を、使い切りました。${NEXT_MONTH}`
    : `${PLAN_NAMES.free}で今月使えるAIの分を、使い切りました。${NEXT_MONTH}`;
}

const allSpent = (budget: 'total' | 'free') =>
  new AppError(
    'ai_limit',
    budget === 'free'
      ? `${PLAN_NAMES.free}の人が今月使えるAIの分は、全員の分を合わせて、もうなくなりました。${NEXT_MONTH}`
      : `いまはAIを使えません。${NEXT_MONTH}`,
  );

/** いま新しく始める仕事に使える、この人の残り。働いているものが先に取っている分は、入らない。 */
export async function leftNow(tx: Queryable, env: AskingEnv, userId: string): Promise<number> {
  const { plan } = await planOf(tx, userId);
  const { month } = await spendingOf(tx, userId);
  const { total, free } = await leftForAll(tx, env, plan);
  return Math.max(0, Math.min(monthlyLimit(env, plan) - month, total, free));
}

/** AIに聞いてよいか。費用は、聞いた人から引く。この1回に使ってよい費用を返す。 */
export async function requireBudget(
  tx: Queryable,
  env: AskingEnv,
  userId: string,
  /** 1回の上限。残りが少なければ、これより少ない額を返すことがある。 */
  wanted = env.AI_REPLY_USD * DOLLAR,
): Promise<number> {
  const { plan } = await planOf(tx, userId);
  const budget = await budgetOf(tx, env, userId, plan, false, wanted);
  if (budget.state === 'open') return budget.cost;
  if (budget.state === 'month') {
    throw new AppError('ai_limit', await monthSpent(tx, env, userId, plan));
  }
  if (budget.state === 'total' || budget.state === 'free') throw allSpent(budget.state);
  throw new AppError('ai_busy', 'AIがいま書いているものが終わってから、もう一度試してください');
}

/** エージェントに頼んでよいか。費用は、頼んだ人ではなく、承認した人から引く。この1回に使ってよい費用を返す。 */
export async function requireAgentBudget(
  tx: Queryable,
  env: AskingEnv,
  approvedBy: string,
  userId: string,
  usd = env.AI_AGENT_RUN_USD,
): Promise<number> {
  const { plan } = await planOf(tx, approvedBy);
  const budget = await budgetOf(tx, env, approvedBy, plan, true, usd * DOLLAR);
  if (budget.state === 'open') return budget.cost;
  if (budget.state === 'month') {
    throw new AppError(
      'ai_limit',
      approvedBy === userId
        ? await monthSpent(tx, env, userId, plan)
        : 'このエージェントを承認した人が、使えるAIの分を使い切っています。分が戻ると、また動かせます',
    );
  }
  if (budget.state === 'day') {
    throw new AppError(
      'ai_limit',
      'エージェントが1日に使える分を、使い切りました。明日から、また動かせます',
    );
  }
  if (budget.state === 'total' || budget.state === 'free') throw allSpent(budget.state);
  throw new AppError('ai_busy', '実行中のエージェントが終わってから、もう一度試してください');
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

export const toReply = (run: Run, agent: string | null, reads: Reply['reads']): Reply => ({
  id: run.id,
  question: run.question,
  agent,
  status: run.status,
  problem: run.problem,
  reads,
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
  /** わからなければ省く。先に取っておいた、1回の上限のままになる。 */
  cost?: number;
  usage?: Usage;
  model?: string;
  summary?: string;
  /** 指示を確かめただけなら、その結果。 */
  checked?: Run['checked'];
}

/** 返事やエージェントの仕事が、時間の上限を超えた。 */
export class TooLong extends Error {}

export async function finishRun(
  db: Queryable,
  run: Run,
  { status, problem = null, cost, usage, model, summary, checked }: RunResult,
): Promise<void> {
  await db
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
    .where(and(eq(agentRuns.id, run.id), active));
  await announce(db, run);
}
