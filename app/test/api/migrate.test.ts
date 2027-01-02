import { afterAll, beforeAll, expect, it } from 'vitest';
import { runMigrations } from '../../src/parts/migrations.ts';
import { database, MIGRATIONS, useApi } from '../setup.ts';

/** 手元と試験では、何でもできる人としてつなぐ。本番のAPIに渡す権限が足りなくても、気づけない。 */
const ROLE = `app_${process.pid}`;

useApi();
beforeAll(async () => {
  await database.pool.query(`create role ${ROLE}`);
  await runMigrations(database.pool, MIGRATIONS, [ROLE]);
});
afterAll(async () => {
  await database.pool.query(`drop owned by ${ROLE}`);
  await database.pool.query(`drop role ${ROLE}`);
});

it('APIは、すべての表の行を読み書きでき、表の形は変えられない', async () => {
  const { rows } = await database.pool.query<{ name: string; allowed: boolean }>(
    `select format('%I.%I', schemaname, tablename) as name,
       has_schema_privilege($1, schemaname, 'usage')
         and (select bool_and(has_table_privilege($1, format('%I.%I', schemaname, tablename), one))
              from unnest(array['select', 'insert', 'update', 'delete']) as one) as allowed
     from pg_tables where schemaname not in ('pg_catalog', 'information_schema', 'drizzle')`,
    [ROLE],
  );
  expect(rows.map(({ name }) => name)).toContain('drive.files');
  // 残高の増減の記録は、書き足すだけ。
  const denied = rows.filter(({ allowed }) => !allowed).map(({ name }) => name);
  expect(denied).toEqual(['account.entries']);
  const { rows: entries } = await database.pool.query(
    `select one from unnest(array['select', 'insert', 'update', 'delete']) as one
     where has_table_privilege($1, 'account.entries', one)`,
    [ROLE],
  );
  expect(entries.map(({ one }) => one)).toEqual(['select', 'insert']);
  const { rows: creates } = await database.pool.query(
    `select nspname from pg_namespace
     where nspname in ('public', 'drive', 'account') and has_schema_privilege($1, nspname, 'create')`,
    [ROLE],
  );
  expect(creates).toEqual([]);
});
