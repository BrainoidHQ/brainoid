import {
  COUPON_VALID_DAYS,
  type Coupon,
  type CouponPreview,
  type CreateCoupon,
  type CreatedCoupon,
  type UsedCoupon,
} from '@brainoid/contract';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { recordAgreement, requireAgreement, type TermsPolicy } from '../auth/terms.ts';
import { createToken, hashToken } from '../auth/tokens.ts';
import { findUser, registerUser } from '../auth/users.ts';
import type { Identity } from '../auth/verify.ts';
import type { Database, Queryable } from '../db/client.ts';
import { coupons, planGrants, users } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { paymentOf, planOf } from './plans.ts';

/**
 * AIプランを無料で使えるクーポン。運営する人だけが作れて、リンクを知っている人が、決めた人数まで使える。
 * まだ登録していない人は、使うと同時に利用者になる。プロジェクトは、自分で作るところから始まる。
 */

type Row = typeof coupons.$inferSelect;
const DAY = 24 * 60 * 60 * 1000;
const LISTED = 200;

const toCoupon = (row: Row, usedBy: Coupon['usedBy']): Coupon => ({
  id: row.id,
  memo: row.memo,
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
  userId: string,
  input: CreateCoupon,
): Promise<CreatedCoupon> {
  const token = createToken();
  const [row] = await db
    .insert(coupons)
    .values({
      ...input,
      tokenHash: hashToken(token),
      createdBy: userId,
      expiresAt: new Date(Date.now() + COUPON_VALID_DAYS * DAY),
    })
    .returning();
  if (!row) throw new Error('クーポンを作れませんでした');
  return { ...toCoupon(row, []), token };
}

/** 新しい順。使い終わったものも、だれに渡したかを見返せるように残す。 */
export async function listCoupons(db: Queryable): Promise<Coupon[]> {
  const rows = await db.select().from(coupons).orderBy(desc(coupons.createdAt)).limit(LISTED);
  if (!rows.length) return [];
  const uses = await db
    .select({
      couponId: planGrants.couponId,
      userId: users.id,
      displayName: users.displayName,
      endsAt: planGrants.endsAt,
    })
    .from(planGrants)
    .innerJoin(users, eq(users.id, planGrants.userId))
    .where(
      inArray(
        planGrants.couponId,
        rows.map((row) => row.id),
      ),
    )
    .orderBy(asc(planGrants.createdAt));
  return rows.map((row) =>
    toCoupon(
      row,
      uses.flatMap(({ couponId, userId, displayName, endsAt }) =>
        couponId === row.id ? [{ userId, displayName, endsAt: endsAt?.toISOString() ?? null }] : [],
      ),
    ),
  );
}

/** これから使えないようにする。もう使った人のプランは、そのまま続く。 */
export async function revokeCoupon(db: Queryable, couponId: string): Promise<void> {
  const revoked = await db
    .update(coupons)
    .set({ revokedAt: new Date() })
    .where(and(eq(coupons.id, couponId), isNull(coupons.revokedAt)))
    .returning({ id: coupons.id });
  if (!revoked.length) throw new AppError('not_found', 'このクーポンは、もう取り消されています');
}

const isUsable = (row: Row) =>
  row.revokedAt === null && row.expiresAt > new Date() && row.useCount < row.people;

const unusable = () =>
  new AppError(
    'coupon_invalid',
    'このクーポンは使えません。期限が過ぎたか、もう使われています。くれた人に、新しいリンクを頼んでください',
  );

export async function previewCoupon(db: Queryable, token: string): Promise<CouponPreview> {
  const [row] = await db
    .select()
    .from(coupons)
    .where(eq(coupons.tokenHash, hashToken(token)));
  if (!row || !isUsable(row)) throw unusable();
  return { months: row.months, expiresAt: row.expiresAt.toISOString() };
}

/**
 * クーポンを使う。AIプランの途中なら、いまの終わりから続けて数える。
 * 同じ人が2度押しても、1回分しか使わない。
 */
export async function applyCoupon(
  db: Database,
  policy: TermsPolicy,
  identity: Identity,
  token: string,
  agreed?: string,
): Promise<UsedCoupon> {
  return db.transaction(async (tx) => {
    // 同時に使われても人数を超えないように、クーポンの行を押さえる。
    const [coupon] = await tx
      .select()
      .from(coupons)
      .where(eq(coupons.tokenHash, hashToken(token)))
      .for('update');
    if (!coupon) throw unusable();
    const known = await findUser(tx, identity); // 停止中のアカウントなら、ここで止まる
    if (known && (await hasUsed(tx, coupon.id, known.id))) {
      return { endsAt: (await planOf(tx, known.id)).endsAt?.toISOString() ?? null };
    }
    if (!isUsable(coupon)) throw unusable();
    // 利用者の行も押さえるので、同じ人が2枚を同時に使っても、2枚分の期間になる。
    if (!known) requireAgreement(policy, agreed);
    const user = await registerUser(tx, identity);
    await recordAgreement(tx, policy, user.id, agreed);
    const { payment } = await paymentOf(tx, user.id);
    if (payment && payment.state !== 'canceling') {
      throw new AppError(
        'bad_request',
        'カードで払っている間は、クーポンを使えません。先に解約すると、払った期間のあとに、続けて使えます',
      );
    }
    const current = await planOf(tx, user.id);
    if (current.plan === 'ai' && current.endsAt === null) {
      throw new AppError(
        'bad_request',
        'もう、期限なしでAIプランを使えます。このクーポンは、ほかの人に渡せます',
      );
    }
    const start = (current.endsAt ?? new Date()).toISOString();
    const [grant] = await tx
      .insert(planGrants)
      .values({
        userId: user.id,
        couponId: coupon.id,
        endsAt:
          coupon.months === null
            ? null
            : sql`${start}::timestamptz + make_interval(months => ${coupon.months})`,
      })
      .returning({ endsAt: planGrants.endsAt });
    await tx
      .update(coupons)
      .set({ useCount: sql`${coupons.useCount} + 1` })
      .where(eq(coupons.id, coupon.id));
    return { endsAt: grant?.endsAt?.toISOString() ?? null };
  });
}

const hasUsed = async (db: Queryable, couponId: string, userId: string) =>
  (await db.$count(
    planGrants,
    and(eq(planGrants.couponId, couponId), eq(planGrants.userId, userId)),
  )) > 0;
