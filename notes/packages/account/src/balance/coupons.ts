import { createHash, randomBytes } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Queryable } from '../database.ts';
import {
  COUPON_VALID_DAYS,
  type Coupon,
  type CouponPreview,
  type CreateCoupon,
  type UsedCoupon,
} from './contract.ts';
import { balancesOf, grant } from './people.ts';
import { accounts, coupons, credits } from './schema.ts';

/** 残高を渡すクーポン。リンクを知っている人が、決めた人数まで使える。 */

type Row = typeof coupons.$inferSelect;
const LISTED = 200;
const sourceOf = (couponId: string) => `coupon:${couponId}`;

/** リンクに入れて渡す、推測できない文字。データベースには、元に戻せない形だけを残す。 */
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** 名前は製品の側が知っているので、ここでは番号だけを返す。 */
export type CouponRecord = Omit<Coupon, 'usedBy'> & { usedBy: string[] };

const toCoupon = (row: Row, usedBy: string[]): CouponRecord => ({
  id: row.id,
  memo: row.memo,
  yen: row.yen,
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
  const token = randomBytes(32).toString('base64url');
  const [row] = await db
    .insert(coupons)
    .values({
      ...input,
      tokenHash: hashToken(token),
      createdBy,
      expiresAt: sql`now() + make_interval(days => ${COUPON_VALID_DAYS})`,
    })
    .returning();
  if (!row) throw new Error('クーポンを作れませんでした');
  return { ...toCoupon(row, []), token };
}

/** 新しい順。使い終わったものも、だれに渡したかを見返せるように残す。 */
export async function listCoupons(db: Queryable): Promise<CouponRecord[]> {
  const rows = await db.select().from(coupons).orderBy(desc(coupons.createdAt)).limit(LISTED);
  if (!rows.length) return [];
  const uses = await db
    .select({ source: credits.source, personId: credits.personId })
    .from(credits)
    .innerJoin(accounts, and(eq(accounts.personId, credits.personId), isNull(accounts.closedAt)))
    .where(
      inArray(
        credits.source,
        rows.map(({ id }) => sourceOf(id)),
      ),
    )
    .orderBy(asc(credits.createdAt));
  return rows.map((row) =>
    toCoupon(
      row,
      uses.flatMap(({ source, personId }) => (source === sourceOf(row.id) ? [personId] : [])),
    ),
  );
}

/** これから使えないようにする。もう渡した残高は、そのまま残る。取り消せたかを返す。 */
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
  const [row] = await db
    .select()
    .from(coupons)
    .where(eq(coupons.tokenHash, hashToken(token)));
  return row && isOpen(row) ? { yen: row.yen, expiresAt: row.expiresAt.toISOString() } : null;
}

/**
 * クーポンの残高を足す。使えなければnull。同じ人が2度押しても、1回分しか足さない。
 * 退会して登録し直した人も、ログインの番号で見分けて、同じ人とみなす。
 * 同時に使われても人数を超えないように、終わるまでクーポンの行を押さえる。
 */
export async function redeemCoupon(
  db: Queryable,
  token: string,
  personId: string,
): Promise<UsedCoupon | null> {
  return db.transaction(async (tx) => {
    const [coupon] = await tx
      .select()
      .from(coupons)
      .where(eq(coupons.tokenHash, hashToken(token)))
      .for('update');
    if (!coupon) return null;
    const source = sourceOf(coupon.id);
    const [own] = await tx
      .select({ id: credits.id })
      .from(credits)
      .where(and(eq(credits.source, source), eq(credits.personId, personId)));
    if (!own) {
      if (!isOpen(coupon) || (await hasLeftWith(tx, source, personId))) return null;
      await grant(tx, { personId, kind: 'gift', yen: coupon.yen, source });
      await tx
        .update(coupons)
        .set({ useCount: coupon.useCount + 1 })
        .where(eq(coupons.id, coupon.id));
    }
    return { yen: coupon.yen, balanceYen: (await balancesOf(tx, [personId])).get(personId) ?? 0 };
  });
}

/** 前に登録していたときに、同じものを使ったか。 */
async function hasLeftWith(tx: Queryable, source: string, personId: string): Promise<boolean> {
  const marks = tx
    .select({ marks: accounts.marks })
    .from(accounts)
    .where(eq(accounts.personId, personId));
  const [before] = await tx
    .select({ id: credits.id })
    .from(credits)
    .innerJoin(accounts, eq(accounts.personId, credits.personId))
    .where(and(eq(credits.source, source), sql`${accounts.marks} && (${marks})`))
    .limit(1);
  return before !== undefined;
}
