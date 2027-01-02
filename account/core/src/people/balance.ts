import type { AiAccount, UsePage, UsePlace } from '@brainoid/account-contract';
import type { Queryable } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { BalanceEnv } from '../env.ts';
import { listUses, openAccount, type Policy, viewAccount } from '../index.ts';
import { users } from './schema.ts';

/** 利用者の、AIの残高。残高そのもの（account/core の balance）は、設定も、利用者の表も知らない。 */

export const policyOf = (env: BalanceEnv): Policy => ({
  yenPerUsd: env.AI_YEN_PER_USD ?? 0,
  trialYen: env.AI_TRIAL_YEN,
  monthlyUsd: env.AI_MONTHLY_USD,
  autoDailyUsd: env.AI_AGENT_DAILY_USD,
  totalMonthlyUsd: env.AI_TOTAL_MONTHLY_USD,
  trialMonthlyUsd: env.AI_TRIAL_TOTAL_MONTHLY_USD,
});

/** 残高の持ち主にする。まだなら、お試しを受け取る。 */
export async function ensureAccount(db: Queryable, env: BalanceEnv, userId: string): Promise<void> {
  const [user] = await db.select({ login: users.authUid }).from(users).where(eq(users.id, userId));
  if (!user) throw new Error('利用者が見つかりません');
  await openAccount(db, policyOf(env), { personId: userId, loginIds: [user.login] });
}

export async function getAiAccount(
  db: Queryable,
  env: BalanceEnv,
  userId: string,
): Promise<AiAccount> {
  await ensureAccount(db, env, userId);
  return viewAccount(db, policyOf(env), userId);
}

const PAGE = 50;
const cursorSchema = z
  .string()
  .regex(/^[^_]+_[^_]+$/)
  .transform((value) => value.split('_'))
  .pipe(z.tuple([z.iso.datetime().transform((at) => new Date(at)), z.uuid()]))
  .transform(([at, id]) => ({ at, id }));

export function readUseCursor(value: string | undefined): { at: Date; id: string } | null {
  if (!value) return null;
  const result = cursorSchema.safeParse(value);
  if (!result.success) throw new AppError('bad_request', '続きの場所を読み取れません');
  return result.data;
}

/** 仕事をした場所の、名前と開き方。知っているのは、仕事をした製品だけ。 */
export type PlacesOfUses = (
  db: Queryable,
  userId: string,
  uses: readonly { product: string; id: string }[],
) => Promise<ReadonlyMap<string, UsePlace>>;

/** 残高から引いた1回ずつ。場所は、本人がいまも開けるものだけを添える。 */
export async function listOwnUses(
  db: Queryable,
  userId: string,
  after: { at: Date; id: string } | null,
  placesOf: PlacesOfUses,
): Promise<UsePage> {
  const found = await listUses(db, userId, after, PAGE + 1);
  const lines = found.slice(0, PAGE);
  const last = found.length > PAGE ? lines.at(-1) : undefined;
  const places = await placesOf(db, userId, lines);
  return {
    lines: lines.map((line) => ({ ...line, place: places.get(line.id) ?? null })),
    next: last ? `${last.at}_${last.id}` : null,
  };
}
