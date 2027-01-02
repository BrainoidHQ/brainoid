import type { UsePlace } from '@brainoid/account-contract';
import { ensureAccount, hold, policyOf, type Refusal } from '@brainoid/account-core';
import type { Queryable } from '@brainoid/shared-server';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { AskingEnv } from '../env.ts';
import { notePath } from '../projects/paths.ts';
import { agentRuns, notes, projectMembers, projects } from '../schema.ts';

/**
 * AIの費用を、だれの残高から、どう引くか。残高そのものはAccount（account/core）が持ち、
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

/** 残高から引いた仕事をした、ノートの場所。本人がいまも開けるものだけを返す。 */
export async function placesOfUses(
  db: Queryable,
  userId: string,
  uses: readonly { product: string; id: string }[],
): Promise<Map<string, UsePlace>> {
  const ids = uses.flatMap(({ product, id }) => (product === PRODUCT ? [id] : []));
  if (!ids.length) return new Map();
  const places = await db
    .select({ id: agentRuns.id, slug: projects.slug, title: notes.title })
    .from(agentRuns)
    .innerJoin(notes, and(eq(notes.id, agentRuns.noteId), isNull(notes.deletedAt)))
    .innerJoin(projects, and(eq(projects.id, agentRuns.projectId), isNull(projects.deletedAt)))
    .innerJoin(
      projectMembers,
      and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, userId)),
    )
    .where(inArray(agentRuns.id, ids));
  return new Map(places.map(({ id, slug, title }) => [id, { title, path: notePath(slug, title) }]));
}
