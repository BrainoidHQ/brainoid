import type { Terms } from '@brainoid/contract';
import { and, eq } from 'drizzle-orm';
import type { Queryable } from '../db/client.ts';
import { agreements } from '../db/schema.ts';
import type { ServerEnv } from '../env.ts';
import { AppError } from '../http/errors.ts';

/**
 * 利用規約とプライバシーポリシーへの同意。だれが、いつ、どの版に同意したかを残す。
 * 決めていないサーバーでは、何も尋ねず、何も残さない。
 */
export type TermsPolicy = Pick<ServerEnv, 'TERMS_URL' | 'PRIVACY_URL' | 'TERMS_VERSION'>;

export const termsOf = ({ TERMS_URL, PRIVACY_URL, TERMS_VERSION }: TermsPolicy): Terms | null =>
  TERMS_URL && PRIVACY_URL && TERMS_VERSION
    ? { url: TERMS_URL, privacyUrl: PRIVACY_URL, version: TERMS_VERSION }
    : null;

/**
 * いまの版に同意しているかを確かめる。登録する前にも呼ぶ。同意しない人の名前やメールアドレスは、残さない。
 * agreedは、いま画面で同意した版。
 */
export async function requireAgreement(
  db: Queryable,
  policy: TermsPolicy,
  userId: string | undefined,
  agreed: string | undefined,
): Promise<void> {
  const version = termsOf(policy)?.version;
  if (!version || agreed === version) return;
  if (agreed) {
    throw new AppError(
      'terms_required',
      '利用規約が新しくなっています。画面を読み込み直して、もう一度確かめてください',
    );
  }
  const [agreement] = userId
    ? await db
        .select()
        .from(agreements)
        .where(and(eq(agreements.userId, userId), eq(agreements.version, version)))
    : [];
  if (!agreement) {
    throw new AppError('terms_required', '利用規約とプライバシーポリシーに、同意してください');
  }
}

/** 同意した版を残す。前に同意した版の記録も、消さない。 */
export async function recordAgreement(
  db: Queryable,
  policy: TermsPolicy,
  userId: string,
  agreed: string | undefined,
): Promise<void> {
  if (!agreed || agreed !== termsOf(policy)?.version) return;
  await db.insert(agreements).values({ userId, version: agreed }).onConflictDoNothing();
}
