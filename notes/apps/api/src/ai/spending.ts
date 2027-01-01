import {
  hold,
  listUses,
  openAccount,
  type Policy,
  type Refusal,
  viewAccount,
} from '@brainoid/account';
import type { AiAccount, UsePage } from '@brainoid/account/contract';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { Queryable } from '../db/client.ts';
import { agentRuns, notes, projectMembers, projects, users } from '../db/schema.ts';
import type { AskingEnv } from '../env.ts';
import { AppError } from '../http/errors.ts';

/**
 * AIの費用を、だれの残高から、どう引くか。残高そのものはAccount（packages/account）が持ち、
 * ここでは、ノートの仕事をAccountの言葉に直して渡す。円の計算も、残りの計算も、ここではしない。
 */

/** Accountの記録に残る、この製品の名前と、使いみち。画面での名前は、残高の画面が決める。 */
export const PRODUCT = 'notes';
export type Use =
  /** ノートで `@AI` に聞いた。 */
  | 'ask'
  | 'chat'
  | 'rewrite'
  /** エージェントに、人が頼んだ。メンションか「今すぐ実行」。 */
  | 'mention'
  /** 時刻や、ノートに起きたことで、エージェントが自動で動いた。 */
  | 'agent'
  /** エージェントの指示を確かめた。 */
  | 'check'
  /** 録音から議事録を作った。 */
  | 'minutes'
  /** 人が書いたノートを、自動で整えた。 */
  | 'tidy';

export const policyOf = (env: AskingEnv): Policy => ({
  yenPerUsd: env.AI_YEN_PER_USD ?? 0,
  trialYen: env.AI_TRIAL_YEN,
  monthlyUsd: env.AI_MONTHLY_USD,
  autoDailyUsd: env.AI_AGENT_DAILY_USD,
  totalMonthlyUsd: env.AI_TOTAL_MONTHLY_USD,
  trialMonthlyUsd: env.AI_TRIAL_TOTAL_MONTHLY_USD,
});

/** 残高の持ち主にする。まだなら、お試しを受け取る。 */
export async function ensureAccount(db: Queryable, env: AskingEnv, userId: string): Promise<void> {
  const [user] = await db.select({ login: users.authUid }).from(users).where(eq(users.id, userId));
  if (!user) throw new Error('利用者が見つかりません');
  await openAccount(db, policyOf(env), { personId: userId, loginIds: [user.login] });
}

export const jobOf = (runId: string) => ({ product: PRODUCT, jobId: runId });

export interface Spending {
  /** これから作る、働いた記録の番号。 */
  runId: string;
  payerId: string;
  use: Use;
  isAuto: boolean;
  /** この1回に使ってよい上限。100万分の1ドル。 */
  cost: number;
}

/** 始める前に取り置く。costは、この1回に使ってよい費用。残りが少なければ、頼んだ上限より少ない。 */
export async function holdCost(
  tx: Queryable,
  env: AskingEnv,
  { runId, payerId, use, isAuto, cost }: Spending,
): Promise<{ state: 'open'; cost: number; isOverTotal: boolean } | { state: Refusal }> {
  await ensureAccount(tx, env, payerId);
  const held = await hold(tx, policyOf(env), {
    ...jobOf(runId),
    personId: payerId,
    use,
    isAuto,
    maxUsd: cost,
  });
  return held.state === 'open'
    ? { state: 'open', cost: held.usd, isOverTotal: held.isOverTotal }
    : held;
}

// ---- 本人に見せる ----

export async function getAiAccount(
  db: Queryable,
  env: AskingEnv,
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

/** 残高から引いた1回ずつ。ノートの名前は、本人がいまも開けるものだけを添える。 */
export async function listOwnUses(
  db: Queryable,
  userId: string,
  after: { at: Date; id: string } | null,
): Promise<UsePage> {
  const found = await listUses(db, userId, after, PAGE + 1);
  const lines = found.slice(0, PAGE);
  const last = found.length > PAGE ? lines.at(-1) : undefined;
  const ids = lines.flatMap(({ product, id }) => (product === PRODUCT ? [id] : []));
  const places = ids.length
    ? await db
        .select({ id: agentRuns.id, slug: projects.slug, title: notes.title })
        .from(agentRuns)
        .innerJoin(notes, and(eq(notes.id, agentRuns.noteId), isNull(notes.deletedAt)))
        .innerJoin(projects, and(eq(projects.id, agentRuns.projectId), isNull(projects.deletedAt)))
        .innerJoin(
          projectMembers,
          and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, userId)),
        )
        .where(inArray(agentRuns.id, ids))
    : [];
  const placeOf = new Map(
    places.map(({ id, slug, title }) => [
      id,
      { title, path: `/projects/${slug}/notes/${encodeURIComponent(title)}` },
    ]),
  );
  return {
    lines: lines.map((line) => ({ ...line, place: placeOf.get(line.id) ?? null })),
    next: last ? `${last.at}_${last.id}` : null,
  };
}
