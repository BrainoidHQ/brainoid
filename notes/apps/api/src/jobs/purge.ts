import { openDrive } from '@brainoid/drive';
import { openDatabase } from '../db/client.ts';
import { parseDatabaseEnv, parsePurgeEnv } from '../env.ts';
import { log, run } from '../log.ts';
import { databaseGb, purgeExpired } from '../purge.ts';
import { reportUnerased } from '../recordings/recordings.ts';

/** 削除や書き込みから30日過ぎたものを完全に消す。1日1回動く。 */
run(async () => {
  const { db, close } = await openDatabase(parseDatabaseEnv(process.env), {
    statement_timeout: 10 * 60_000,
  });
  const { DATABASE_ALERT_GB, RECORDINGS_BUCKET, FILES_DIR } = parsePurgeEnv(process.env);
  const purged = await purgeExpired(db);
  const opened = openDrive({ bucket: RECORDINGS_BUCKET, folder: FILES_DIR });
  let files = 0;
  for (let count = -1; opened && count !== 0; files += count) {
    count = await opened.drive.sweep(db, reportUnerased);
  }
  const size = await databaseGb(db);
  await close();
  log.info({ ...purged, files, databaseGb: size }, '期限の過ぎたものを消しました');
  // ERRORで残すと、運営する人にメールが届く。ディスクは自動で増え、減らすことはできない。
  if (size > DATABASE_ALERT_GB) log.error({ databaseGb: size }, 'データベースが大きくなっています');
});
