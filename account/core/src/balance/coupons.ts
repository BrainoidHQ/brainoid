import {
  COUPON_VALID_DAYS,
  type Coupon,
  type CouponPreview,
  type CreateCoupon,
  type UsedCoupon,
} from '@brainoid/account-contract';
import { and, arrayOverlaps, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Queryable } from '../database.ts';
import { extendPlus } from '../payments/payments.ts';
import type { Cashier } from '../payments/stripe.ts';
import { showPlus } from '../plus/plus.ts';
import { createCode, hashToken, readCode } from '../tokens.ts';
import { balancesOf, grant } from './people.ts';
import { accounts, coupons, couponUses } from './schema.ts';

/** 残高や、Plusの無料期間を渡すクーポン。コードを知っている人が、決めた人数まで使える。 */

type Row = typeof coupons.$inferSelect;
const LISTED = 200;
/** 前に配ったリンクには、大文字と小文字を区別する、長いトークンが入っている。期限の30日が過ぎれば、消してよい。 */
const isNamedBy = (token: string) =>
  inArray(coupons.tokenHash, [hashToken(readCode(token)), hashToken(token)]);

/** 名前は製品の側が知っているので、ここでは番号だけを返す。 */
export type CouponRecord = Omit<Coupon, 'usedBy'> & { usedBy: string[] };

const toCoupon = (row: Row, usedBy: string[]): CouponRecord => ({
  id: row.id,
  memo: row.memo,
  yen: row.yen,
  months: row.months,
  people: row.people,
  useCount: row.useCount,
  createdAt: row.createdAt.toISOString(),
  expiresAt: row.expiresAt.toISOString(),
  isRevoked: row.revokedAt !== null,
  usedBy,
});

export async function createCoupon(
  db: Queryable,
  createdBy: string,
  input: CreateCoupon,
): Promise<CouponRecord & { token: string }> {
  const token = createCode();
  const [row] = await db
    .insert(coupons)
    .values({
      ...input,
      tokenHash: hashToken(token),
      createdBy,
      expiresAt: sql`now() + make_interval(days => ${COUPON_VALID_DAYS})`,
    })
    .returning();
  if (!row) throw new Error('クーポンを作成できませんでした');
  return { ...toCoupon(row, []), token };
}

/** 新しい順。使い終わったものも、だれに渡したかを見返せるように残す。 */
export async function listCoupons(db: Queryable): Promise<CouponRecord[]> {
  const rows = await db.select().from(coupons).orderBy(desc(coupons.createdAt)).limit(LISTED);
  if (!rows.length) return [];
  const uses = await db
    .select({ couponId: couponUses.couponId, personId: couponUses.personId })
    .from(couponUses)
    .innerJoin(accounts, and(eq(accounts.personId, couponUses.personId), isNull(accounts.closedAt)))
    .where(
      inArray(
        couponUses.couponId,
        rows.map(({ id }) => id),
      ),
    )
    .orderBy(asc(couponUses.createdAt));
  return rows.map((row) =>
    toCoupon(
      row,
      uses.flatMap(({ couponId, personId }) => (couponId === row.id ? [personId] : [])),
    ),
  );
}

/** これから使えないようにする。もう渡したものは、そのまま残る。取り消せたかを返す。 */
export async function revokeCoupon(db: Queryable, couponId: string): Promise<boolean> {
  const revoked = await db
    .update(coupons)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(coupons.id, couponId), isNull(coupons.revokedAt)))
    .returning({ id: coupons.id });
  return revoked.length > 0;
}

const isOpen = (row: Row) =>
  row.revokedAt === null && row.expiresAt > new Date() && row.useCount < row.people;

/** 使えるクーポンなら、その中身。使えなければnull。 */
export async function previewCoupon(db: Queryable, token: string): Promise<CouponPreview | null> {
  const [row] = await db.select().from(coupons).where(isNamedBy(token));
  if (!row || !isOpen(row)) return null;
  return { yen: row.yen, months: row.months, expiresAt: row.expiresAt.toISOString() };
}

/**
 * クーポンを使う。unusableなら使えず、tooLongとfailingは、Plusを延ばせなかった（extendPlus）。どれも、何も渡さない。
 * 同じ人が2度押しても、1回分しか渡さない。退会して登録し直した人も、ログインの番号で見分けて、同じ人とみなす。
 * 同時に使われても人数を超えないように、終わるまでクーポンの行を押さえる。
 */
export async function redeemCoupon(
  db: Queryable,
  token: string,
  personId: string,
  cashier: Cashier | null,
): Promise<UsedCoupon | 'unusable' | 'tooLong' | 'failing'> {
  return db.transaction(async (tx) => {
    const [coupon] = await tx.select().from(coupons).where(isNamedBy(token)).for('update');
    if (!coupon) return 'unusable';
    const user = await userOf(tx, coupon.id, personId);
    if (user !== personId) {
      if (user !== null || !isOpen(coupon)) return 'unusable';
      if (coupon.months) {
        const result = await extendPlus(tx, cashier, personId, coupon.months);
        if (result !== 'added') return result;
      }
      if (coupon.yen) {
        const source = `coupon:${coupon.id}`;
        await grant(tx, { personId, kind: 'gift', yen: coupon.yen, source });
      }
      await tx.insert(couponUses).values({ couponId: coupon.id, personId });
      await tx
        .update(coupons)
        .set({ useCount: coupon.useCount + 1 })
        .where(eq(coupons.id, coupon.id));
    }
    return {
      yen: coupon.yen,
      months: coupon.months,
      balanceYen: (await balancesOf(tx, [personId])).get(personId) ?? 0,
      plus: await showPlus(tx, personId),
    };
  });
}

/** この人が前に使ったときの番号。退会して登録し直していれば、いまの番号とは違う。使っていなければnull。 */
async function userOf(tx: Queryable, couponId: string, personId: string): Promise<string | null> {
  const marks = tx
    .select({ marks: accounts.marks })
    .from(accounts)
    .where(eq(accounts.personId, personId));
  const used = await tx
    .select({ personId: couponUses.personId })
    .from(couponUses)
    .innerJoin(accounts, eq(accounts.personId, couponUses.personId))
    .where(and(eq(couponUses.couponId, couponId), arrayOverlaps(accounts.marks, marks)));
  return used.some((use) => use.personId === personId) ? personId : (used[0]?.personId ?? null);
}
