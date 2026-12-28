import { iconNameSchema, pageKey } from '@brainoid/contract';
import { desc, eq, inArray } from 'drizzle-orm';
import type { Database, Queryable } from '../db/client.ts';
import { iconNames } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';

/** 利用者ごとのアイコンの名前。新しい順で、先頭が今の名前。 */
export async function iconNamesOf(
  db: Queryable,
  userIds: readonly string[],
): Promise<Map<string, string[]>> {
  const rows = userIds.length
    ? await db
        .select()
        .from(iconNames)
        .where(inArray(iconNames.userId, [...userIds]))
        .orderBy(desc(iconNames.chosenAt))
    : [];
  const names = new Map<string, string[]>();
  for (const row of rows) names.set(row.userId, [...(names.get(row.userId) ?? []), row.name]);
  return names;
}

/** 今の名前を返す。まだなければ、表示名から作る。 */
export async function ensureIconName(
  db: Queryable,
  userId: string,
  displayName: string,
): Promise<string> {
  const current = (await iconNamesOf(db, [userId])).get(userId)?.[0];
  if (current) return current;
  const cleaned = displayName.replace(/[\s[\]/.]+/gu, '').slice(0, 24);
  const base = iconNameSchema.safeParse(cleaned).success ? cleaned : 'user';
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}${n < 20 ? n : Math.floor(Math.random() * 1_000_000)}`;
    const [taken] = await db
      .insert(iconNames)
      .values({ nameKey: pageKey(name), name, userId })
      .onConflictDoNothing()
      .returning();
    if (taken) return name;
  }
}

export async function changeIconName(db: Database, userId: string, name: string): Promise<string> {
  const nameKey = pageKey(name);
  await db.transaction(async (tx) => {
    const [saved] = await tx
      .insert(iconNames)
      .values({ nameKey, name, userId })
      // 自分が前に使っていた名前なら、選び直せる。
      .onConflictDoUpdate({
        target: iconNames.nameKey,
        set: { name, chosenAt: new Date() },
        setWhere: eq(iconNames.userId, userId),
      })
      .returning();
    if (!saved) throw new AppError('icon_taken', 'この名前は、ほかの人が使っています');
  });
  return name;
}
