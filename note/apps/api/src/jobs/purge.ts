import { openDatabase } from '../db/client.ts';
import { parseDatabaseEnv } from '../env.ts';
import { log, run } from '../log.ts';
import { purgeExpired } from '../purge.ts';

/** 削除や書き込みから30日過ぎたものを完全に消す。1日1回動く。 */
run(async () => {
  const { db, close } = await openDatabase(parseDatabaseEnv(process.env), {
    statement_timeout: 10 * 60_000,
  });
  const purged = await purgeExpired(db);
  await close();
  log.info(purged, '期限の過ぎたものを消しました');
});
