import { openDrive } from '@brainoid/drive';
import { openDatabase } from '../db/client.ts';
import { parseDatabaseEnv, parsePurgeEnv } from '../env.ts';
import { reportUnerased } from '../files/files.ts';
import { driveSettings } from '../files/space.ts';
import { log, run } from '../log.ts';
import { databaseGb, purgeExpired } from '../purge.ts';

/** 削除や書き込みから30日過ぎたものを完全に消す。1日1回動く。 */
run(async () => {
  const { db, close } = await openDatabase(parseDatabaseEnv(process.env), {
    statement_timeout: 10 * 60_000,
  });
  const env = parsePurgeEnv(process.env);
  const purged = await purgeExpired(db);
  const opened = openDrive(driveSettings(env));
  let files = 0;
  for (let count = -1; opened && count !== 0; files += count) {
    count = await opened.drive.sweep(db, reportUnerased);
  }
  const size = await databaseGb(db);
  await close();
  log.info({ ...purged, files, databaseGb: size }, '期限切れのデータを削除しました');
  // ERRORで残すと、運営する人にメールが届く。ディスクは自動で増え、減らすことはできない。
  if (size > env.DATABASE_ALERT_GB)
    log.error({ databaseGb: size }, 'データベースが大きくなっています');
});
