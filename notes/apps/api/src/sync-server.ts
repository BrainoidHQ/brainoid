import { createVerifier } from './auth/verify.ts';
import { openDatabase } from './db/client.ts';
import { parseDatabaseEnv, parseSyncEnv } from './env.ts';
import { LIMITS, scaleLimits } from './limits/limits.ts';
import { log, run } from './log.ts';
import { SyncServer } from './sync/server.ts';

run(async () => {
  const env = parseSyncEnv(process.env);
  const database = await openDatabase(parseDatabaseEnv(process.env));
  const verify = createVerifier({
    projectId: env.AUTH_PROJECT_ID,
    emulatorUrl: env.AUTH_EMULATOR_URL,
    providers: env.SIGN_IN_PROVIDERS,
  });
  const server = new SyncServer({
    database,
    verify,
    version: env.APP_VERSION,
    limits: scaleLimits(LIMITS, env.LIMITS_SCALE),
    ipHeader: env.CLIENT_IP_HEADER,
  });
  const port = await server.start(env.PORT);
  log.info({ port, version: env.APP_VERSION }, '同期サーバーが起動しました');

  process.once('SIGTERM', () => {
    log.info('停止します');
    void server
      .stop()
      .then(() => database.close())
      .finally(() => process.exit(0));
  });
});
