import { hadPlus, hasPlus, hasPlusPlan, type PlusEnv } from '@brainoid/account-core';
import type { Queryable } from '@brainoid/shared-server';
import { and, eq, exists, type SQL, sql } from 'drizzle-orm';
import { noteSnapshots, notes, projectMembers } from './schema.ts';

/** 会費のBrainoid Plusの人に、Notesで増えるもの。量は、Accountの設定（plusShape）にある。 */

const DAY = 24 * 60 * 60 * 1000;
const MB = 1024 ** 2;
/** Plusが終わってから、古い版を消すまでの日数。払い直すまでの間に、消えてしまわないようにする。 */
const GRACE_DAYS = 30;

/** 議事録にする録音の、1つの大きさ（バイト）。 */
export const recordingBytes = async (db: Queryable, env: PlusEnv, userId: string) =>
  MB *
  (hasPlusPlan(env) && (await hasPlus(db, userId)) ? env.RECORDING_MB_WITH_PLUS : env.RECORDING_MB);

// ---- ノートの前の版 ----
// 版は、書いた人ではなく、プロジェクトの持ち主の分として残す。持ち主の1人がPlusなら、参加者はだれでも使える。

const ownedBySomeoneWithPlus = (db: Queryable, since: Date) =>
  and(eq(projectMembers.role, 'owner'), hadPlus(db, projectMembers.userId, since));

/** このプロジェクトで、前の版を残す日数。 */
export async function historyDays(db: Queryable, env: PlusEnv, projectId: string): Promise<number> {
  if (!hasPlusPlan(env)) return env.HISTORY_DAYS;
  const owners = await db
    .select({ userId: projectMembers.userId })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), ownedBySomeoneWithPlus(db, new Date())))
    .limit(1);
  return owners.length ? env.HISTORY_DAYS_WITH_PLUS : env.HISTORY_DAYS;
}

/** 残す日数を過ぎた版か。 */
export function isVersionOver(db: Queryable, env: PlusEnv, now: Date): SQL | undefined {
  const before = (days: number) => new Date(now.getTime() - days * DAY);
  const over = (days: number) => sql`${noteSnapshots.savedAt} < ${before(days)}`;
  if (!hasPlusPlan(env)) return over(env.HISTORY_DAYS);
  const isKept = exists(
    db
      .select({ noteId: notes.id })
      .from(notes)
      .innerJoin(projectMembers, eq(projectMembers.projectId, notes.projectId))
      .where(
        and(eq(notes.id, noteSnapshots.noteId), ownedBySomeoneWithPlus(db, before(GRACE_DAYS))),
      ),
  );
  return and(over(env.HISTORY_DAYS), sql`(${over(env.HISTORY_DAYS_WITH_PLUS)} or not ${isKept})`);
}
