import type { Plan } from '@brainoid/contract';
import { and, desc, eq, gt, isNull, or } from 'drizzle-orm';
import type { Queryable } from '../db/client.ts';
import { planGrants } from '../db/schema.ts';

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
