import { fileURLToPath } from 'node:url';
import { log, openDatabase, parseDatabaseEnv, run } from '@brainoid/shared-server';
import { runMigrations } from './parts/migrations.ts';

run(async () => {
  const { pool, close } = await openDatabase(parseDatabaseEnv(process.env), {
    statement_timeout: 10 * 60_000,
  });
  const directory = fileURLToPath(new URL('../migrations', import.meta.url));
  const roles = (process.env.APP_DB_ROLES ?? '').split(',').filter(Boolean);
  await runMigrations(pool, directory, roles);
  await close();
  log.info('データベースは最新です');
});
