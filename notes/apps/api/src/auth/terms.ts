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
export type TermsPolicy = Pick<ServerEnv, 'TERMS'>;

const japaneseDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' });

/**
 * いまの版と、その次の版。次の版は、効力が生じる日になると、ひとりでに、いまの版になる。
 * 最初の版だけは、効力が生じる日より前でも、いまの版とみなす。
 */
export function termsOf(
  { TERMS }: TermsPolicy,
  now = new Date(),
): { current: Terms | null; next: Terms | null } {
  const today = japaneseDay.format(now);
  const at = Math.max(
    0,
    TERMS.findLastIndex(({ version }) => version <= today),
  );
  return { current: TERMS[at] ?? null, next: TERMS[at + 1] ?? null };
}

/** いま画面で同意した版が、いまの版かを確かめる。登録する前に呼ぶ。同意しない人のことは、何も残さない。 */
export function requireAgreement(policy: TermsPolicy, agreed: string | undefined): void {
  const { current } = termsOf(policy);
  if (!current || agreed === current.version) return;
  throw new AppError(
    'terms_required',
    agreed
      ? '利用規約が新しくなっています。画面を読み込み直して、もう一度確かめてください'
      : '利用規約とプライバシーポリシーに、同意してください',
  );
}

/** 使っている人が、いまの版に、まだ同意していないか。 */
export async function mustAgree(
  db: Queryable,
  policy: TermsPolicy,
  userId: string,
): Promise<boolean> {
  const { current } = termsOf(policy);
  if (!current) return false;
  const rows = await db
    .select({ version: agreements.version })
    .from(agreements)
    .where(and(eq(agreements.userId, userId), eq(agreements.version, current.version)));
  return !rows.length;
}

/** 同意した版を残す。前に同意した版の記録も、消さない。 */
export async function recordAgreement(
  db: Queryable,
  policy: TermsPolicy,
  userId: string,
  agreed: string | undefined,
): Promise<void> {
  if (!agreed || agreed !== termsOf(policy).current?.version) return;
  await db.insert(agreements).values({ userId, version: agreed }).onConflictDoNothing();
}
