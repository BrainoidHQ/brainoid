import { noteKey, usernameSchema } from '@brainoid/contract';
import { desc, eq, inArray } from 'drizzle-orm';
import type { Database, Queryable } from '../db/client.ts';
import { usernames } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';

/** 利用者ごとのユーザー名。新しい順で、先頭が今の名前。 */
export async function usernamesOf(
  db: Queryable,
  userIds: readonly string[],
): Promise<Map<string, string[]>> {
  const rows = userIds.length
    ? await db
        .select()
        .from(usernames)
        .where(inArray(usernames.userId, [...userIds]))
        .orderBy(desc(usernames.chosenAt))
    : [];
  const names = new Map<string, string[]>();
  for (const { userId, name } of rows) {
    if (userId) names.set(userId, [...(names.get(userId) ?? []), name]);
  }
  return names;
}

/** 今のユーザー名を返す。まだなければ、表示名から仮に決める。あとから本人が変えられる。 */
export async function ensureUsername(
  db: Queryable,
  userId: string,
  displayName: string,
): Promise<string> {
  const current = (await usernamesOf(db, [userId])).get(userId)?.[0];
  if (current) return current;
  const cleaned = displayName.replace(/[^\p{L}\p{M}\p{N}_-]+/gu, '').slice(0, 24);
  const base = usernameSchema.safeParse(cleaned).success ? cleaned : 'user';
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}${n < 20 ? n : Math.floor(Math.random() * 1_000_000)}`;
    const [taken] = await db
      .insert(usernames)
      .values({ nameKey: noteKey(name), name, userId })
      .onConflictDoNothing()
      .returning();
    if (taken) return name;
  }
}

export async function changeUsername(db: Database, userId: string, name: string): Promise<string> {
  const nameKey = noteKey(name);
  await db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(usernames)
      .values({ nameKey, name, userId })
      // 自分が前に使っていた名前なら、選び直せる。
      .onConflictDoUpdate({
        target: usernames.nameKey,
        set: { name, chosenAt: new Date() },
        setWhere: eq(usernames.userId, userId),
      })
      .returning();
    if (!saved) {
      throw new AppError(
        'username_taken',
        `「${name}」は、すでに使われています。別の名前を書いてください`,
      );
    }
  });
  return name;
}
