import type { User } from '@brainoid/account-core';
import { usernamesOf } from '@brainoid/account-core';
import type { PresenceUser } from '@brainoid/notes-contract';
import { isOpenableBy } from '@brainoid/notes-core';
import { notes } from '@brainoid/notes-core/schema';
import type { Queryable } from '@brainoid/shared-server';
import { and, eq, isNull } from 'drizzle-orm';

/** この人が、このノートを開けるか。開けるなら、プロジェクトの番号を返す。 */
export async function findOpenableNote(
  db: Queryable,
  userId: string,
  noteId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ projectId: notes.projectId })
    .from(notes)
    .where(and(eq(notes.id, noteId), isNull(notes.deletedAt), isOpenableBy(userId)));
  return row?.projectId ?? null;
}

export async function toPresenceUser(db: Queryable, user: User): Promise<PresenceUser> {
  const names = await usernamesOf(db, [user.id]);
  return {
    id: user.id,
    name: names.get(user.id)?.[0] ?? user.displayName,
    photoUrl: user.photoUrl,
  };
}
