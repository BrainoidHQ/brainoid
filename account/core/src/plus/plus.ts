import { PLUS_MONTHS_MAX, type Plus } from '@brainoid/account-contract';
import { and, type Column, eq, exists, gt, inArray, or, type SQL, sql } from 'drizzle-orm';
import { accounts } from '../balance/schema.ts';
import type { Queryable } from '../database.ts';
import { cards } from '../payments/schema.ts';

/**
 * 会費のBrainoid Plusを、いま使えるか、いつまで使えるか。
 * クーポンでもらった無料の期間（accounts.plusUntil）か、会費を払った期間（cards.usableUntil）のどちらかが
 * 残っていれば使える。過ぎれば、何もしなくても無料と同じになる。製品は、使えるかどうかだけを聞く。
 */

const isActive = or(gt(accounts.plusUntil, sql`now()`), gt(cards.usableUntil, sql`now()`));

/** Plusが終わる日時。会費を払い続ける人には、ない。 */
export const plusEndsAt: SQL<Date | null> =
  sql`case when ${cards.state} is distinct from 'renewing' then greatest(${accounts.plusUntil}, ${cards.at}) end`.mapWith(
    accounts.plusUntil,
  );

const NONE: Plus = { isActive: false, endsAt: null, payment: null, hasReceipts: false };

/** 何人かの、Plusの様子。1度も使ったことのない人は入らない。 */
export async function plusOf(
  db: Queryable,
  personIds: readonly string[],
): Promise<Map<string, Plus>> {
  if (!personIds.length) return new Map();
  const rows = await db
    .select({
      personId: accounts.personId,
      isActive: sql<boolean>`coalesce(${isActive}, false)`,
      endsAt: plusEndsAt,
      card: cards,
    })
    .from(accounts)
    .leftJoin(cards, eq(cards.personId, accounts.personId))
    .where(inArray(accounts.personId, [...personIds]));
  return new Map(
    rows.map(({ personId, isActive, endsAt, card }) => [
      personId,
      {
        isActive,
        endsAt: isActive ? (endsAt?.toISOString() ?? null) : null,
        payment:
          card?.state && card.at
            ? { state: card.state, yen: card.yen ?? 0, at: card.at.toISOString() }
            : null,
        hasReceipts: Boolean(card?.subscriptionId),
      },
    ]),
  );
}

export const showPlus = async (db: Queryable, personId: string): Promise<Plus> =>
  (await plusOf(db, [personId])).get(personId) ?? NONE;

export async function hasPlus(db: Queryable, personId: string): Promise<boolean> {
  const rows = await db
    .select({ personId: accounts.personId })
    .from(accounts)
    .leftJoin(cards, eq(cards.personId, accounts.personId))
    .where(and(eq(accounts.personId, personId), isActive));
  return rows.length > 0;
}

/** この列の人が、この日時よりあとに、Plusを使えていたか。製品が、何人もの分を1回で調べるのに使う。 */
export const hadPlus = (db: Queryable, personId: Column, since: Date): SQL =>
  exists(
    db
      .select({ personId: accounts.personId })
      .from(accounts)
      .leftJoin(cards, eq(cards.personId, accounts.personId))
      .where(
        and(
          eq(accounts.personId, personId),
          or(gt(accounts.plusUntil, since), gt(cards.usableUntil, since)),
        ),
      ),
  );

/**
 * 無料の期間をnか月足す。使っている途中なら、いまの終わりから延ばす。
 * 先の12か月を超えるなら、何も足さずにfalse。同時に足しても、行を1つずつ直すので、超えない。
 */
export async function addPlus(
  db: Queryable,
  personId: string,
  months: number,
  /** 会費を払っている人なら、払った期間の終わり。無料の期間は、そのあとに続ける。 */
  paidUntil: Date | null,
): Promise<boolean> {
  const paid = sql`${paidUntil?.toISOString() ?? null}::timestamptz`;
  const until = later(sql`greatest(${accounts.plusUntil}, ${paid}, now())`, months);
  // 払った1か月は、数に入れない。月の長さの違いで断らないように、3日の余裕を持たせる。
  const limit = paidUntil
    ? later(sql`now() + interval '3 days'`, PLUS_MONTHS_MAX + 1)
    : later(sql`now()`, PLUS_MONTHS_MAX);
  const added = await db
    .update(accounts)
    .set({ plusUntil: until })
    .where(and(eq(accounts.personId, personId), sql`${until} <= ${limit}`))
    .returning({ personId: accounts.personId });
  return added.length > 0;
}

/** 「1か月後の同じ日」は、日本時間の日付で決める。 */
const later = (at: SQL, months: number) =>
  sql`(((${at}) at time zone 'Asia/Tokyo') + make_interval(months => ${months}::int)) at time zone 'Asia/Tokyo'`;
