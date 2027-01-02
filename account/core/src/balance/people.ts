import { createHash } from 'node:crypto';
import { type CreditKind, GIVEN_MONTHS } from '@brainoid/account-contract';
import { and, arrayOverlaps, asc, count, eq, gt, gte, inArray, lte, sql } from 'drizzle-orm';
import type { Queryable } from '../database.ts';
import { hasBalance, isUsable, MICRO, type Policy } from './db.ts';
import { accounts, credits, entries } from './schema.ts';

/** 残高の持ち主と、残高の増減。減らすのは、仕事の精算（jobs.ts）と、ここの期限切れ、返金、退会だけ。 */

/** だれのものかを、退会したあとも見分けるための文字。ログインの番号そのものは残さない。 */
const markOf = (loginId: string) => createHash('sha256').update(loginId).digest('hex');

/**
 * 残高の持ち主にする。何度呼んでもよい。残高を使うサーバーなら、はじめの1回だけ、お試しを渡す。
 * 退会して登録し直すと、personIdは変わる。お試しは、ログインの番号で見分けて、2度は渡さない。
 */
export async function openAccount(
  db: Queryable,
  policy: Policy,
  { personId, loginIds }: { personId: string; loginIds: readonly string[] },
): Promise<void> {
  const marks = loginIds.map(markOf);
  await db.insert(accounts).values({ personId, marks }).onConflictDoNothing();
  if (!hasBalance(policy) || policy.trialYen <= 0) return;
  const isTried = async (tx: Queryable) => {
    const [tried] = await tx
      .select({ id: credits.id })
      .from(credits)
      .innerJoin(accounts, eq(accounts.personId, credits.personId))
      .where(and(arrayOverlaps(accounts.marks, marks), eq(credits.kind, 'trial')))
      .limit(1);
    return tried !== undefined;
  };
  if (await isTried(db)) return;
  await db.transaction(async (tx) => {
    // 2つの画面から同時に来ても、お試しは1回だけにする。
    await tx.select().from(accounts).where(eq(accounts.personId, personId)).for('no key update');
    if (!(await isTried(tx))) await grant(tx, { personId, kind: 'trial', yen: policy.trialYen });
  });
}

/**
 * 残高を足す。同じsourceからは、1人に1度しか足さない。足したかを返す。
 * もらった分には期限が付き、買った分には付かない。
 */
export async function grant(
  db: Queryable,
  {
    personId,
    kind,
    yen,
    source = null,
  }: { personId: string; kind: CreditKind; yen: number; source?: string | null },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [credit] = await tx
      .insert(credits)
      .values({
        personId,
        kind,
        amount: yen * MICRO,
        remaining: yen * MICRO,
        source,
        ...(kind === 'deposit'
          ? {}
          : { expiresAt: sql`now() + make_interval(months => ${GIVEN_MONTHS})` }),
      })
      .onConflictDoNothing()
      .returning();
    if (!credit) return false;
    await tx
      .insert(entries)
      .values({ personId, creditId: credit.id, kind: 'grant', yen: credit.amount });
    // 次に少なくなったときに、また知らせる。
    await tx.update(accounts).set({ lowAt: null }).where(eq(accounts.personId, personId));
    return true;
  });
}

/** 期限の過ぎた残高を、0にして記録する。使えないようにするのは期限そのものなので、遅れて呼んでもよい。 */
export const expireCredits = (db: Queryable): Promise<number> =>
  db.transaction((tx) => empty(tx, 'expire', lte(credits.expiresAt, sql`now()`)));

/** 買った残高の残り。yenは、カードに返せる額。1円に満たない分は、返せない。 */
export async function depositsOf(
  db: Queryable,
  personId: string,
): Promise<{ source: string; yen: number }[]> {
  const left = await db
    .select({ source: credits.source, remaining: credits.remaining })
    .from(credits)
    .where(
      and(
        eq(credits.personId, personId),
        eq(credits.kind, 'deposit'),
        gte(credits.remaining, MICRO),
      ),
    )
    .orderBy(asc(credits.id));
  return left.flatMap(({ source, remaining }) =>
    source ? [{ source, yen: Math.floor(remaining / MICRO) }] : [],
  );
}

/** 買って、まだ使われていない残高の、全員の合計（円）。あとで返すかもしれないお金で、法律の届け出も、この額で決まる。 */
export async function unusedDeposits(db: Queryable): Promise<number> {
  const [row] = await db
    .select({ yen: sql<string>`coalesce(sum(${credits.remaining}), 0)`.mapWith(Number) })
    .from(credits)
    .where(eq(credits.kind, 'deposit'));
  return Math.floor((row?.yen ?? 0) / MICRO);
}

interface Deposit {
  personId: string;
  source: string;
}

/** 買った残高のうち、返したので減らしてある額（円）。買っていなければnull。 */
export async function returnedFrom(
  db: Queryable,
  { personId, source }: Deposit,
): Promise<number | null> {
  const [row] = await db
    .select({
      yen: sql<string>`coalesce(-sum(${entries.yen}) filter (where ${entries.kind} = 'refund'), 0)`.mapWith(
        Number,
      ),
    })
    .from(credits)
    .leftJoin(entries, eq(entries.creditId, credits.id))
    .where(and(eq(credits.personId, personId), eq(credits.source, source)))
    .groupBy(credits.id);
  return row ? row.yen / MICRO : null;
}

/**
 * 買った残高の残りを、これまでに返した額の合計（円）に合わせる。もう使った分は、減らせない。
 * 前に減らした分は数え直さないので、何度呼んでもよい。返金が取り消されて合計が減れば、減らした分を戻す。
 */
export async function setReturned(tx: Queryable, deposit: Deposit, yen: number): Promise<void> {
  const { personId, source } = deposit;
  const [credit] = await tx
    .select()
    .from(credits)
    .where(and(eq(credits.personId, personId), eq(credits.source, source)))
    .for('no key update');
  if (!credit) return;
  const done = (await returnedFrom(tx, deposit)) ?? 0;
  const less = Math.min((yen - done) * MICRO, credit.remaining);
  if (!less) return;
  await tx
    .update(credits)
    .set({ remaining: credit.remaining - less })
    .where(eq(credits.id, credit.id));
  await tx.insert(entries).values({ personId, creditId: credit.id, kind: 'refund', yen: -less });
}

/**
 * 残りが、増減の記録の合計と合わないものを数える。ふだんは必ず0。
 * 記録を残さずに残高を書き換えられたか、こちらの計算が間違っている。
 */
export async function countMismatches(db: Queryable): Promise<number> {
  const recorded = db
    .select({ creditId: entries.creditId, yen: sql<string>`sum(${entries.yen})`.as('yen') })
    .from(entries)
    .groupBy(entries.creditId)
    .as('recorded');
  const [found] = await db
    .select({ mismatches: count() })
    .from(credits)
    .leftJoin(recorded, eq(recorded.creditId, credits.id))
    .where(sql`${credits.remaining} <> coalesce(${recorded.yen}, 0)`);
  return found?.mismatches ?? 0;
}

/** 退会した人の残高を片付ける。買った分は、先に返しておく（payments.tsのendPayment）。増減の記録は残す。 */
export async function closeAccount(db: Queryable, personId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(accounts).set({ closedAt: sql`now()` }).where(eq(accounts.personId, personId));
    await empty(tx, 'close', eq(credits.personId, personId));
  });
}

async function empty(
  tx: Queryable,
  kind: 'expire' | 'close',
  which: ReturnType<typeof and>,
): Promise<number> {
  const left = await tx
    .select()
    .from(credits)
    .where(and(which, gt(credits.remaining, 0)))
    .orderBy(credits.id)
    .for('no key update');
  if (!left.length) return 0;
  await tx.insert(entries).values(
    left.map(({ id, personId, remaining }) => ({
      personId,
      creditId: id,
      kind,
      yen: -remaining,
    })),
  );
  await tx
    .update(credits)
    .set({ remaining: 0 })
    .where(
      inArray(
        credits.id,
        left.map(({ id }) => id),
      ),
    );
  return left.length;
}

/** 利用を止める。残高は減らさず、使えなくするだけ。 */
export const freezeAccount = (db: Queryable, personId: string) => setFrozen(db, personId, true);
export const unfreezeAccount = (db: Queryable, personId: string) => setFrozen(db, personId, false);

async function setFrozen(db: Queryable, personId: string, isFrozen: boolean): Promise<void> {
  await db
    .update(accounts)
    .set({ frozenAt: isFrozen ? sql`now()` : null })
    .where(eq(accounts.personId, personId));
}

/** 何人かの残高（円）。残高を持ったことのない人は入らない。 */
export async function balancesOf(
  db: Queryable,
  personIds: readonly string[],
): Promise<Map<string, number>> {
  if (!personIds.length) return new Map();
  const rows = await db
    .select({
      personId: credits.personId,
      yen: sql<string>`sum(${credits.remaining})`.mapWith(Number),
    })
    .from(credits)
    .where(and(inArray(credits.personId, [...personIds]), isUsable()))
    .groupBy(credits.personId);
  return new Map(rows.map(({ personId, yen }) => [personId, yen / MICRO]));
}
