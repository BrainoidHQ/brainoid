import { createHash } from 'node:crypto';
import { noteKey } from '@brainoid/contract';
import { desc, eq, inArray } from 'drizzle-orm';
import type { Database, Queryable } from '../db/client.ts';
import { retiredUsernames, usernames } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { randomLetters } from '../random.ts';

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
  for (const { userId, name } of rows) names.set(userId, [...(names.get(userId) ?? []), name]);
  return names;
}

/**
 * 今のユーザー名を返す。まだなければ、仮の名前を決める。あとから本人が変えられる。
 * 本名を使うと、本人が選ぶ前にほかの人の本文に書かれ、変えても残ってしまうので、意味のない文字にする。
 */
export async function ensureUsername(db: Queryable, userId: string): Promise<string> {
  const current = (await usernamesOf(db, [userId])).get(userId)?.[0];
  if (current) return current;
  for (;;) {
    const name = `user-${randomLetters(6)}`;
    const nameKey = noteKey(name);
    const isMine = await db.transaction(async (tx) => {
      const [taken] = await tx
        .insert(usernames)
        .values({ nameKey, name, userId })
        .onConflictDoNothing()
        .returning();
      if (!taken) return false;
      // 退会した人の仮の名前と、たまたま同じになることもある。その名前は、本文に残っている。
      if (!(await findRetired(tx, [nameKey])).length) return true;
      await tx.delete(usernames).where(eq(usernames.nameKey, nameKey));
      return false;
    });
    if (isMine) return name;
  }
}

export async function changeUsername(
  db: Database,
  userId: string,
  name: string,
  { isAdmin }: { isAdmin: boolean },
): Promise<string> {
  if (!isAdmin && isReserved(name)) {
    throw new AppError(
      'bad_request',
      `「${name}」は、このサービスを運営する人と間違えやすいので使えません。別の名前を書いてください`,
    );
  }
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
    // 退会と同時に来ても、名前が空いてから、退会した人の名前だと気づけるように、あとから確かめる。
    if (!saved || (await findRetired(tx, [nameKey])).length) {
      throw new AppError(
        'username_taken',
        `「${name}」は、すでに使われています。別の名前を書いてください`,
      );
    }
  });
  return name;
}

/**
 * 退会する人の名前を、ほかの人が使えないようにしてから手放す。名前そのものは残さず、
 * 同じ名前を書かれたときに、それとわかるハッシュだけを残す。
 */
export async function retireUsernames(tx: Queryable, userId: string): Promise<void> {
  const names = await tx
    .delete(usernames)
    .where(eq(usernames.userId, userId))
    .returning({ nameKey: usernames.nameKey });
  if (!names.length) return;
  await tx
    .insert(retiredUsernames)
    .values(names.map(({ nameKey }) => ({ nameHash: hashName(nameKey) })))
    .onConflictDoNothing();
}

/** 渡した名前のうち、だれかのユーザー名か、退会した人のユーザー名だったもの。`noteKey` の形で返す。 */
export async function findUsernames(db: Queryable, names: readonly string[]): Promise<Set<string>> {
  const keys = [...new Set(names.map(noteKey))];
  if (!keys.length) return new Set();
  const rows = await db
    .select({ key: usernames.nameKey })
    .from(usernames)
    .where(inArray(usernames.nameKey, keys));
  return new Set([...rows.map(({ key }) => key), ...(await findRetired(db, keys))]);
}

async function findRetired(db: Queryable, nameKeys: readonly string[]): Promise<string[]> {
  const rows = await db
    .select({ hash: retiredUsernames.nameHash })
    .from(retiredUsernames)
    .where(inArray(retiredUsernames.nameHash, nameKeys.map(hashName)));
  const retired = new Set(rows.map(({ hash }) => hash));
  return nameKeys.filter((key) => retired.has(hashName(key)));
}

const hashName = (nameKey: string) => createHash('sha256').update(nameKey).digest('hex');

/** 飾りの記号を足しただけの名前も、同じ名前とみなす。 */
const plain = (name: string) =>
  noteKey(name)
    .normalize('NFKD')
    .replace(/[\p{M}_-]+/gu, '');

/** このサービスを運営する人か、全員への呼びかけに見える名前。運営する人（`ADMIN_EMAILS`）だけが使える。 */
const RESERVED = new Set(
  [
    ...['admin', 'administrator', 'moderator', 'operator', 'owner', 'root', 'staff', 'system'],
    ...['help', 'info', 'official', 'security', 'support', 'all', 'channel', 'everyone', 'here'],
    ...['管理', '管理人', '管理者', '事務局', '窓口', 'サポート', 'システム', 'スタッフ'],
    ...['全員', 'みんな', 'みなさん', '皆さん', 'メンバー', '退会した人'],
  ].map(plain),
);
const RESERVED_PARTS = ['brainoid', 'ブレイノイド', '運営', '公式'].map(plain);

function isReserved(name: string): boolean {
  const key = plain(name);
  return RESERVED.has(key) || RESERVED_PARTS.some((part) => key.includes(part));
}
