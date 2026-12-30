import { fileURLToPath } from 'node:url';
import { openDatabase } from '../db/client.ts';
import { runMigrations } from '../db/migrate.ts';
import { parseDatabaseEnv } from '../env.ts';
import { log, run } from '../log.ts';

run(async () => {
  const { pool, close } = await openDatabase(parseDatabaseEnv(process.env), {
    statement_timeout: 10 * 60_000,
  });
  const directory = fileURLToPath(new URL('../../migrations', import.meta.url));
  const roles = (process.env.APP_DB_ROLES ?? '').split(',').filter(Boolean);
  await runMigrations(pool, directory, roles);
  await close();
  log.info('データベースは最新です');
});
