import { AUTO_LIMIT_YEN, AUTO_RESERVE_YEN, type CreditKind } from '@brainoid/account-contract';
import { and, arrayOverlaps, asc, eq, gt, inArray, type SQL, sql } from 'drizzle-orm';
import type { Queryable } from '../database.ts';
import { dayStart, hasBalance, isUsable, lockHolds, MICRO, monthStart, type Policy } from './db.ts';
import { accounts, credits, entries, jobs } from './schema.ts';

/** AIの仕事1つ分の費用。取り置く、精算する、取り消すの3つ。同じ仕事の番号で2度呼んでも、引くのは1度だけ。 */

export interface JobKey {
  product: string;
  jobId: string;
}

export interface HoldRequest extends JobKey {
  personId: string;
  /** 使いみち。言葉は製品が決める。 */
  use: string;
  /** 人が頼んだのではなく、自動で動くか。自動で動くものには、本人が決めた月の上限がある。 */
  isAuto: boolean;
  /** この1回に使ってよい上限。100万分の1ドル。 */
  maxUsd: number;
}

/**
 * 断る理由。
 * empty：本人の分を使い切った。wait：いま動いているものが終われば足りる。
 * auto：自動で動くAIの、月の上限に達した。day：その1日の上限に達した。reserve：残高が少ないので、自動で動くAIは休む。
 * trial：お試しの人全員の分がなくなった。total：全体の上限に達した。frozen：利用を止められている。
 */
export type Refusal = 'empty' | 'wait' | 'auto' | 'day' | 'reserve' | 'trial' | 'total' | 'frozen';

export type Hold =
  | {
      state: 'open';
      /** この1回に使ってよい費用。100万分の1ドル。残りが少なければ、頼んだ上限より少ない。 */
      usd: number;
      /** 全体の上限を超えているが、買った残高なので動かした。運営する人に知らせる。 */
      isOverTotal: boolean;
    }
  | { state: Refusal };

/**
 * 1回の上限の、この割合も残っていなければ、使い切ったとみなす。
 * 始めても、読める量も書ける量も足りず、費用だけがかかる。
 */
const LEAST_SHARE = 0.2;
/** 今回の上限と、これより少なければ始めない額。 */
interface Need {
  cap: number;
  least: number;
}
const isShort = (left: number, { least }: Need) => left <= 0 || left < least;
/** 取り置いたまま、精算も取り消しもされなければ、これで戻る。 */
const HELD_FOR = sql`now() + interval '6 hours'`;

const isLive = sql`(${jobs.state} <> 'held' or ${jobs.expiresAt} > now())`;
const isThisMonth = sql`${jobs.createdAt} >= ${monthStart}`;

/** 始める前に呼び、上限まで取り置く。足りなければ、理由を返して、何も取り置かない。 */
export async function hold(tx: Queryable, policy: Policy, request: HoldRequest): Promise<Hold> {
  const { personId, product, jobId, use, isAuto, maxUsd } = request;
  await lockHolds(tx);
  const [person] = await tx.select().from(accounts).where(eq(accounts.personId, personId));
  if (!person) throw new Error('残高の所有者が見つかりません。先に openAccount を呼んでください');
  const [same] = await tx.select().from(jobs).where(isJob(request));
  if (same) {
    if (same.state !== 'held') throw new Error(`仕事 ${jobId} は、すでに精算済みです`);
    return { state: 'open', usd: same.usd, isOverTotal: false };
  }
  if (person.frozenAt) return { state: 'frozen' };

  let need: Need = { cap: maxUsd, least: maxUsd * LEAST_SHARE };
  if (isAuto) {
    const today = await autoToday(tx, person.marks);
    const left = policy.autoDailyUsd * MICRO - today.used;
    if (isShort(left, need)) return { state: 'day' };
    if (isShort(left - today.held, need)) return { state: 'wait' };
    need = { ...need, cap: Math.min(need.cap, left - today.held) };
  }
  const price = policy.yenPerUsd;
  const plan = await planFor(tx, policy, person, need, isAuto);
  if (typeof plan === 'string') {
    // 月の上限に達したことは、その月に1度だけ知らせる。残高が少ないことは、足すまで1度だけ。
    if (plan === 'auto' || plan === 'reserve') await note(tx, personId, plan);
    return { state: plan };
  }

  const usd = price > 0 ? Math.floor(plan.amount / price) : Math.floor(plan.amount);
  const yen = usd * price;
  const trialYen = Math.min(plan.trial, yen);
  await tx.insert(jobs).values({
    product,
    jobId,
    personId,
    use,
    isAuto,
    price,
    usd,
    yen,
    trialYen,
    giftYen: Math.min(plan.gift, yen - trialYen),
    expiresAt: HELD_FOR,
  });
  return { state: 'open', usd, isOverTotal: plan.isOverTotal };
}

/** この上限で、いくら取り置けるか。残高を使うなら円、使わないならドルで、どちらも100万分の1。 */
async function planFor(
  db: Queryable,
  policy: Policy,
  person: typeof accounts.$inferSelect,
  need: Need,
  isAuto: boolean,
): Promise<Plan | Refusal> {
  const price = policy.yenPerUsd;
  const forAll = await leftForAll(db, policy);
  if (!hasBalance(policy)) {
    return planAllowance(need, await allowanceOf(db, policy, person.marks), forAll.total);
  }
  return planBalance(
    { cap: need.cap * price, least: need.least * price },
    await purseOf(db, person),
    isAuto,
    { total: forAll.total * price, trial: forAll.trial },
  );
}

/**
 * 人がいま新しく頼むとしたら、いくらまで使えるか。100万分の1ドル。取り置いてある分は入らない。
 * 長さで費用が決まる仕事を、頼む前に、足りるかどうか見せるために使う。取り置くときに、もう一度確かめる。
 */
export async function leftOf(db: Queryable, policy: Policy, personId: string): Promise<number> {
  const [person] = await db.select().from(accounts).where(eq(accounts.personId, personId));
  if (!person || person.frozenAt) return 0;
  const all: Need = { cap: Number.POSITIVE_INFINITY, least: 0 };
  const plan = await planFor(db, policy, person, all, false);
  if (typeof plan === 'string') return 0;
  return Math.floor(hasBalance(policy) ? plan.amount / policy.yenPerUsd : plan.amount);
}

const isJob = ({ product, jobId }: JobKey) => and(eq(jobs.product, product), eq(jobs.jobId, jobId));

type Kinds = Record<CreditKind, number>;
interface Purse {
  /** いまの残高と、そのうち、取り置いていない分。 */
  all: number;
  free: Kinds;
  /** 自動で動くAIの、月の上限と、今月使った分、取り置いている分。 */
  auto: { limit: number; used: number; held: number };
}

interface Plan extends Record<Exclude<CreditKind, 'deposit'>, number> {
  amount: number;
  isOverTotal: boolean;
}

/** 残高の中から、いくら取り置けるか。お試し、もらった分、買った分の順に使う。 */
function planBalance(
  need: Need,
  { all, free, auto }: Purse,
  isAuto: boolean,
  forAll: { total: number; trial: number },
): Plan | Refusal {
  if (isShort(all, need)) return isAuto && all > 0 ? 'reserve' : 'empty';
  let room = Number.POSITIVE_INFINITY;
  const freeAll = free.trial + free.gift + free.deposit;
  if (isAuto) {
    if (isShort(auto.limit - auto.used, need)) return 'auto';
    const reserve = AUTO_RESERVE_YEN * MICRO;
    if (isShort(all - reserve, need)) return 'reserve';
    room = Math.min(auto.limit - auto.used - auto.held, freeAll - reserve);
  }
  if (isShort(Math.min(room, freeAll), need)) return 'wait';

  // お試しともらった分は、全体の上限に達すると使えない。買った分は、いつでも使える。
  const total = Math.max(0, forAll.total);
  const trial = Math.min(free.trial, Math.max(0, forAll.trial), total);
  const gift = Math.min(free.gift, total - trial);
  const usable = trial + gift + free.deposit;
  if (isShort(usable, need)) return isShort(forAll.total, need) ? 'total' : 'trial';
  return { amount: Math.min(need.cap, room, usable), trial, gift, isOverTotal: forAll.total <= 0 };
}

/** 残高を使わないときに、いくら取り置けるか。単位は、100万分の1ドル。 */
function planAllowance(
  need: Need,
  { limit, used, held }: { limit: number; used: number; held: number },
  total: number,
): Plan | Refusal {
  if (isShort(limit - used, need)) return 'empty';
  if (isShort(total, need)) return 'total';
  if (isShort(limit - used - held, need)) return 'wait';
  const amount = Math.min(need.cap, limit - used - held, total);
  return { amount, trial: 0, gift: 0, isOverTotal: false };
}

export const sum = (amount: unknown, when = sql`true`) =>
  sql<string>`coalesce(sum(${amount}) filter (where ${when}), 0)`.mapWith(Number);
const isHeld = sql`${jobs.state} = 'held'`;

async function purseOf(
  db: Queryable,
  { personId, autoLimit }: { personId: string; autoLimit: number | null },
): Promise<Purse> {
  const all: Kinds = { trial: 0, gift: 0, deposit: 0 };
  const left = await db
    .select({ kind: credits.kind, yen: sum(credits.remaining) })
    .from(credits)
    .where(and(eq(credits.personId, personId), isUsable()))
    .groupBy(credits.kind);
  for (const { kind, yen } of left) all[kind] = yen;
  const [held = { trial: 0, gift: 0, yen: 0, auto: 0 }] = await db
    .select({
      trial: sum(jobs.trialYen),
      gift: sum(jobs.giftYen),
      yen: sum(jobs.yen),
      auto: sum(jobs.yen, sql`${jobs.isAuto}`),
    })
    .from(jobs)
    .where(and(eq(jobs.personId, personId), isHeld, isLive));
  return {
    all: all.trial + all.gift + all.deposit,
    free: {
      trial: Math.max(0, all.trial - held.trial),
      gift: Math.max(0, all.gift - held.gift),
      deposit: Math.max(0, all.deposit - (held.yen - held.trial - held.gift)),
    },
    auto: {
      limit: (autoLimit ?? AUTO_LIMIT_YEN) * MICRO,
      used: await autoUsed(db, personId),
      held: held.auto,
    },
  };
}

/** 今月、自動で動いたAIが使った分。 */
export async function autoUsed(db: Queryable, personId: string): Promise<number> {
  const [row] = await db
    .select({ yen: sum(jobs.yen) })
    .from(jobs)
    .where(and(eq(jobs.personId, personId), jobs.isAuto, eq(jobs.state, 'charged'), isThisMonth));
  return row?.yen ?? 0;
}

/** 残高を使わないサーバーで、この人が今月使った分。退会して登録し直しても、前の分を数える。 */
export async function allowanceOf(
  db: Queryable,
  { monthlyUsd }: Policy,
  marks: string[],
): Promise<{ limit: number; used: number; held: number }> {
  return { limit: monthlyUsd * MICRO, ...(await usedBy(db, marks, isThisMonth)) };
}

/** 自動で動いたAIが、今日使った分。 */
const autoToday = (db: Queryable, marks: string[]) =>
  usedBy(db, marks, sql`${jobs.isAuto} and ${jobs.createdAt} >= ${dayStart}`);

/** この人が使った分と、取り置いている分。100万分の1ドル。引かなかった仕事は数えない。 */
async function usedBy(
  db: Queryable,
  marks: string[],
  when: SQL,
): Promise<{ used: number; held: number }> {
  const own = db
    .select({ id: accounts.personId })
    .from(accounts)
    .where(arrayOverlaps(accounts.marks, marks));
  const [row] = await db
    .select({
      used: sum(jobs.usd, sql`${jobs.state} = 'charged'`),
      held: sum(jobs.usd, isHeld),
    })
    .from(jobs)
    .where(and(inArray(jobs.personId, own), when, isLive));
  return { used: row?.used ?? 0, held: row?.held ?? 0 };
}

/** 全員を合わせた分の残り。totalは100万分の1ドル、trialは100万分の1円。引かなかった仕事の費用も、こちらは払っているので数える。 */
async function leftForAll(
  tx: Queryable,
  { totalMonthlyUsd, trialMonthlyUsd, yenPerUsd }: Policy,
): Promise<{ total: number; trial: number }> {
  const [spent] = await tx
    .select({ usd: sum(jobs.usd), trial: sum(jobs.trialYen) })
    .from(jobs)
    .where(and(isThisMonth, isLive));
  return {
    total: totalMonthlyUsd * MICRO - (spent?.usd ?? 0),
    trial: trialMonthlyUsd * yenPerUsd * MICRO - (spent?.trial ?? 0),
  };
}

/** 知らせることが起きた。同じことを、何度も知らせない。 */
async function note(tx: Queryable, personId: string, what: 'auto' | 'reserve'): Promise<void> {
  await tx
    .update(accounts)
    .set(
      what === 'auto'
        ? {
            autoAt: sql`case when ${accounts.autoAt} >= ${monthStart} then ${accounts.autoAt} else now() end`,
          }
        : { lowAt: sql`coalesce(${accounts.lowAt}, now())` },
    )
    .where(eq(accounts.personId, personId));
}

/**
 * 終わった仕事を精算する。かかった費用だけを引き、余りは戻す。取り置いた額より多くは引かない。
 * usdがnullなら、いくらかかったかがわからない。isWaivedなら、こちらの不具合で失敗したので、引かない。
 * どちらでも、全体の上限には、かかった分として数える。
 */
export async function settle(
  tx: Queryable,
  key: JobKey,
  usd: number | null,
  { isWaived = false }: { isWaived?: boolean } = {},
): Promise<void> {
  const [job] = await tx
    .select()
    .from(jobs)
    .where(and(isJob(key), eq(jobs.state, 'held')))
    .for('update');
  if (!job) return;
  const actual = usd ?? job.usd;
  const charged = isWaived ? { yen: 0, trialYen: 0, giftYen: 0 } : await charge(tx, job, actual);
  await tx
    .update(jobs)
    .set({
      ...charged,
      state: isWaived ? 'waived' : 'charged',
      usd: actual,
      settledAt: sql`now()`,
    })
    .where(isJob(key));
}

async function charge(tx: Queryable, job: typeof jobs.$inferSelect, usd: number) {
  const { personId, product, jobId } = job;
  const taken: Kinds = { trial: 0, gift: 0, deposit: 0 };
  let due = Math.min(usd * job.price, job.yen);
  if (due > 0) {
    // 同じ人の仕事が同時に終わっても、残高を1つずつ減らす。
    await tx.select().from(accounts).where(eq(accounts.personId, personId)).for('no key update');
    // 種類は、お試し、もらった分、買った分の順に並んでいる。取り置いたときの分け方を超えては使わない。
    const left = await tx
      .select()
      .from(credits)
      .where(and(eq(credits.personId, personId), gt(credits.remaining, 0), isUsable()))
      .orderBy(asc(credits.kind), asc(credits.expiresAt), asc(credits.id))
      .for('no key update');
    const most: Kinds = {
      trial: job.trialYen,
      gift: job.giftYen,
      deposit: job.yen - job.trialYen - job.giftYen,
    };
    for (const { id, kind, remaining } of left) {
      const yen = Math.min(due, remaining, most[kind] - taken[kind]);
      if (yen <= 0) continue;
      await tx
        .update(credits)
        .set({ remaining: remaining - yen })
        .where(eq(credits.id, id));
      await tx
        .insert(entries)
        .values({ personId, creditId: id, kind: 'use', yen: -yen, product, jobId });
      taken[kind] += yen;
      due -= yen;
    }
    const all = left.reduce((total, { remaining }) => total + remaining, 0);
    const spent = taken.trial + taken.gift + taken.deposit;
    if (all - spent < AUTO_RESERVE_YEN * MICRO) await note(tx, personId, 'reserve');
  }
  return {
    yen: taken.trial + taken.gift + taken.deposit,
    trialYen: taken.trial,
    giftYen: taken.gift,
  };
}

/** 何もしないうちに終わった。引かずに、取り置いた分を戻す。 */
export async function cancel(tx: Queryable, key: JobKey): Promise<void> {
  await tx.delete(jobs).where(and(isJob(key), eq(jobs.state, 'held')));
}
