import type { CardPayment, PaymentState, Plan } from '@brainoid/contract';
import { and, desc, eq, gt, isNull, or, type SQLWrapper, sql } from 'drizzle-orm';
import type { Queryable } from '../db/client.ts';
import { cardPayments, planGrants } from '../db/schema.ts';

/** 人ごとのプラン。ノートの機能は変わらず、毎月使えるAIの量だけが違う。 */

export interface CurrentPlan {
  plan: Plan;
  /** AIプランが終わる日時。無料プランか、期限がなければnull。 */
  endsAt: Date | null;
}

/** まだ終わっていないもの。 */
export const isGoing = () => or(isNull(planGrants.endsAt), gt(planGrants.endsAt, new Date()));

/** いまのプラン。期限が過ぎれば、何もしなくても無料プランに戻る。 */
export async function planOf(db: Queryable, userId: string): Promise<CurrentPlan> {
  const [longest] = await db
    .select({ endsAt: planGrants.endsAt })
    .from(planGrants)
    .where(and(eq(planGrants.userId, userId), isGoing()))
    // PostgreSQLは、大きい順に並べると空を先に出す。期限なしが、いちばん長い。
    .orderBy(desc(planGrants.endsAt))
    .limit(1);
  return longest ? { plan: 'ai', endsAt: longest.endsAt } : { plan: 'free', endsAt: null };
}

export async function findPayment(
  db: Queryable,
  userId: string,
): Promise<typeof cardPayments.$inferSelect | undefined> {
  const [row] = await db.select().from(cardPayments).where(eq(cardPayments.userId, userId));
  return row;
}

/** カードで払った分を使っている人の行。払った期間が終わった人と、1度も払っていない人にはない。 */
export const isUsingPaid = (userId: SQLWrapper | string) =>
  sql`${cardPayments.userId} = ${userId} and exists (
    select 1 from ${planGrants}
    where ${planGrants.userId} = ${cardPayments.userId} and ${planGrants.isPaid} and ${isGoing()}
  )`;

/** カードで払った分を使っているなら、その支払いの様子。 */
export async function paidStateOf(db: Queryable, userId: string): Promise<PaymentState | null> {
  const [row] = await db
    .select({ state: cardPayments.state })
    .from(cardPayments)
    .where(isUsingPaid(userId));
  return row?.state ?? null;
}

/** いまのカードでの支払い。hasReceiptsは、1度でも払ったことがあるか。 */
export async function paymentOf(
  db: Queryable,
  userId: string,
): Promise<{ payment: CardPayment | null; hasReceipts: boolean }> {
  const row = await findPayment(db, userId);
  return {
    payment:
      row?.state && row.at
        ? { state: row.state, yen: row.yen ?? 0, at: row.at.toISOString() }
        : null,
    hasReceipts: Boolean(row?.subscriptionId),
  };
}
