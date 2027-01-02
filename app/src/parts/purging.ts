import { type PlusEnv, purgeAccounts } from '@brainoid/account-core';
import { removeOldTrash } from '@brainoid/drive-core';
import { purgeNotes } from '@brainoid/notes-core';
import type { Database } from '@brainoid/shared-server';
import { sql } from 'drizzle-orm';

export type Purged = Awaited<ReturnType<typeof purgeExpired>>;

/** 期限の過ぎたものを、製品ごとに、完全に消す。1日1回のジョブから呼ぶ。 */
export async function purgeExpired(db: Database, env: PlusEnv, now = new Date()) {
  const accounts = await purgeAccounts(db, now);
  const notes = await purgeNotes(db, env, now);
  /** ごみ箱に入れて30日たったファイル。 */
  const trashed = (await removeOldTrash(db, now)).length;
  return { ...accounts, ...notes, trashed };
}

export async function databaseGb(db: Database): Promise<number> {
  const { rows } = await db.execute<{ bytes: string }>(
    sql`select pg_database_size(current_database()) as bytes`,
  );
  return Math.round(Number(rows[0]?.bytes ?? 0) / 1024 ** 2) / 1024;
}
