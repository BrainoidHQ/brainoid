import {
  createCoupon,
  hasBalance,
  listCoupons,
  previewCoupon,
  redeemCoupon,
  revokeCoupon,
} from '@brainoid/account';
import type {
  Coupon,
  CouponPreview,
  CreateCoupon,
  CreatedCoupon,
  UsedCoupon,
} from '@brainoid/account/contract';
import { inArray } from 'drizzle-orm';
import { ensureAccount, policyOf } from '../ai/spending.ts';
import type { Database, Queryable } from '../db/client.ts';
import { users } from '../db/schema.ts';
import type { AskingEnv } from '../env.ts';
import { AppError } from '../http/errors.ts';
import { recordAgreement, requireAgreement, type TermsPolicy } from './terms.ts';
import { findUser, registerUser } from './users.ts';
import type { Identity } from './verify.ts';

/**
 * 残高をもらえるクーポン。クーポンと残高はAccount（packages/account）が持ち、ここでは、登録と、人の名前だけを受け持つ。
 * まだ登録していない人は、使うと同時に利用者になる。プロジェクトは、自分で作るところから始まる。
 */

const unusable = () =>
  new AppError(
    'coupon_invalid',
    'このクーポンは使えません。期限が過ぎたか、もう使われています。くれた人に、新しいリンクを頼んでください',
  );

export async function showCoupon(db: Queryable, token: string): Promise<CouponPreview> {
  const coupon = await previewCoupon(db, token);
  if (!coupon) throw unusable();
  return coupon;
}

export async function applyCoupon(
  db: Database,
  env: TermsPolicy & AskingEnv,
  identity: Identity,
  token: string,
  agreed?: string,
): Promise<UsedCoupon> {
  return db.transaction(async (tx) => {
    const known = await findUser(tx, identity); // 停止中のアカウントなら、ここで止まる
    if (!known) {
      // 使えないクーポンなら、規約に同意してもらう前に断る。
      await showCoupon(tx, token);
      requireAgreement(env, agreed);
    }
    const user = known ?? (await registerUser(tx, identity));
    await recordAgreement(tx, env, user.id, agreed);
    await ensureAccount(tx, env, user.id);
    // 使えなければ例外になり、登録も取り消される。
    const used = await redeemCoupon(tx, token, user.id);
    if (!used) throw unusable();
    return used;
  });
}

// ---- 運営する人 ----

export async function makeCoupon(
  db: Queryable,
  env: AskingEnv,
  userId: string,
  input: CreateCoupon,
): Promise<CreatedCoupon> {
  if (!hasBalance(policyOf(env))) {
    throw new AppError('bad_request', 'このサーバーは残高を使わないので、クーポンを作れません');
  }
  return { ...(await createCoupon(db, userId, input)), usedBy: [] };
}

/** 新しい順。使った人のうち、退会した人は出さない。 */
export async function showCoupons(db: Queryable): Promise<Coupon[]> {
  const coupons = await listCoupons(db);
  const ids = [...new Set(coupons.flatMap(({ usedBy }) => usedBy))];
  const people = ids.length
    ? await db
        .select({ id: users.id, displayName: users.displayName })
        .from(users)
        .where(inArray(users.id, ids))
    : [];
  const names = new Map(people.map(({ id, displayName }) => [id, displayName]));
  return coupons.map((coupon) => ({
    ...coupon,
    usedBy: coupon.usedBy.flatMap((personId) => {
      const displayName = names.get(personId);
      return displayName === undefined ? [] : [{ personId, displayName }];
    }),
  }));
}

export async function withdrawCoupon(db: Queryable, couponId: string): Promise<void> {
  if (await revokeCoupon(db, couponId)) return;
  throw new AppError('not_found', 'このクーポンは、もう取り消されています');
}
