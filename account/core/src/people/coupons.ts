import {
  type Cashier,
  createCoupon,
  hasBalance,
  type Identity,
  listCoupons,
  previewCoupon,
  redeemCoupon,
  revokeCoupon,
} from '@brainoid/account';
import {
  type Coupon,
  type CouponPreview,
  type CreateCoupon,
  type CreatedCoupon,
  PLUS_MONTHS_MAX,
  type UsedCoupon,
} from '@brainoid/account/contract';
import { inArray } from 'drizzle-orm';
import { ensureAccount, policyOf } from '../ai/spending.ts';
import type { Database, Queryable } from '../db/client.ts';
import { users } from '../db/schema.ts';
import type { AskingEnv } from '../env.ts';
import { AppError, Suspicious } from '../http/errors.ts';
import { recordAgreement, requireAgreement, type TermsPolicy } from './terms.ts';
import { findUser, registerUser } from './users.ts';

/**
 * 残高や、Plusの無料期間をもらえるクーポン。どれもAccount（account/core）が持ち、ここでは、登録と、人の名前だけを受け持つ。
 * まだ登録していない人は、使うと同時に利用者になる。プロジェクトは、自分で作るところから始まる。
 */

const unusable = () =>
  new Suspicious(
    'guessed-link',
    'coupon_invalid',
    'このクーポンは利用できません。有効期限が切れているか、すでに使われています。コードが正しいか確認し、それでも利用できない場合は、渡してくれた人に新しいクーポンを依頼してください',
  );

export async function showCoupon(db: Queryable, token: string): Promise<CouponPreview> {
  const coupon = await previewCoupon(db, token);
  if (!coupon) throw unusable();
  return coupon;
}

export async function applyCoupon(
  db: Database,
  env: TermsPolicy & AskingEnv,
  cashier: Cashier | null,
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
    const used = await redeemCoupon(tx, token, user.id, cashier);
    if (used === 'unusable') throw unusable();
    if (used === 'tooLong') {
      throw new AppError(
        'coupon_too_long',
        `Brainoid Plusを延長できるのは、${PLUS_MONTHS_MAX}か月先までです。このクーポンは未使用のままです`,
      );
    }
    if (used === 'failing') {
      throw new AppError(
        'bad_request',
        'Brainoid Plusの料金をカードから引き落とせていません。先に、アカウントの画面で支払い方法を更新してください。このクーポンは未使用のままです',
      );
    }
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
  if (input.yen && !hasBalance(policyOf(env))) {
    throw new AppError('bad_request', 'このサーバーではAIの残高を使わないため、付与できません');
  }
  if (input.months && env.STORAGE_GB_WITH_PLUS === undefined) {
    throw new AppError('bad_request', 'このサーバーにはBrainoid Plusがないため、付与できません');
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
  throw new AppError('not_found', 'このクーポンは、すでに取り消されています');
}
