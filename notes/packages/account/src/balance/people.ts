import { createHash } from 'node:crypto';
import { and, arrayOverlaps, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import type { Queryable } from '../database.ts';
import { type CreditKind, GIVEN_MONTHS } from './contract.ts';
import { hasBalance, isUsable, MICRO, type Policy } from './db.ts';
import { accounts, credits, entries } from './schema.ts';

/** 残高の持ち主と、残高の増減。減らすのは、仕事の精算（jobs.ts）と、ここの期限切れと退会だけ。 */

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

/** 退会した人の残高を片付ける。もらった分は消える。増減の記録は残す。 */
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
