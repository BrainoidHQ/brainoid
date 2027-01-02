import { openDrive, reportUnerased } from '@brainoid/drive-core';
import { log, openDatabase, parseDatabaseEnv, run } from '@brainoid/shared-server';
import { parsePurgeEnv } from './parts/env.ts';
import { databaseGb, purgeExpired } from './parts/purging.ts';
import { driveSettings } from './parts/storage.ts';

/** 残しておく日数を過ぎたものを、完全に消す。1日1回動く。 */
run(async () => {
  const { db, close } = await openDatabase(parseDatabaseEnv(process.env), {
    statement_timeout: 10 * 60_000,
  });
  const env = parsePurgeEnv(process.env);
  const purged = await purgeExpired(db, env);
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
