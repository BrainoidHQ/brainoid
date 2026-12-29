import type { PresenceUser } from '@brainoid/contract';
import { and, eq, isNull } from 'drizzle-orm';
import { usernamesOf } from '../auth/usernames.ts';
import type { User } from '../auth/users.ts';
import type { Queryable } from '../db/client.ts';
import { pages } from '../db/schema.ts';
import { isOpenableBy } from '../pages/content.ts';

/** この人が、このページを開けるか。開けるなら、プロジェクトの番号を返す。 */
export async function findOpenablePage(
  db: Queryable,
  userId: string,
  pageId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ projectId: pages.projectId })
    .from(pages)
    .where(and(eq(pages.id, pageId), isNull(pages.deletedAt), isOpenableBy(userId)));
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
