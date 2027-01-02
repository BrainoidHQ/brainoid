import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';

/**
 * 表の変更を適用する。デプロイのたびに、新しい版を出す前に動かす。
 * 前の版のAPIがまだ動いている間に適用されるので、列の削除や改名は
 * 「使うのをやめる版」を出してから、次の版で行うこと。
 */
const LOCK_ID = 727_001;
/** 表を置いているところ。増やすときは、ここにも足す。忘れると、本番のAPIだけが、表に触れない。 */
const SCHEMAS = ['public', 'drive', 'account'];

export async function runMigrations(
  pool: pg.Pool,
  directory: string,
  appRoles: readonly string[] = [],
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [LOCK_ID]);
    await migrate(drizzle(client), { migrationsFolder: directory });
    // APIには、行の読み書きだけを許す。表の形は変えられない。
    for (const role of appRoles.map(pg.escapeIdentifier)) {
      for (const schema of SCHEMAS) {
        await client.query(`grant usage on schema ${schema} to ${role}`);
        await client.query(
          `grant select, insert, update, delete on all tables in schema ${schema} to ${role}`,
        );
        await client.query(`grant usage on all sequences in schema ${schema} to ${role}`);
      }
      // 残高の増減の記録は、書き足すだけ。プログラムに間違いがあっても、直すことも消すこともできない。
      await client.query(`revoke update, delete on account.entries from ${role}`);
    }
  } finally {
    // 接続を閉じれば、ロックも必ず外れる。
    client.release(true);
  }
}
