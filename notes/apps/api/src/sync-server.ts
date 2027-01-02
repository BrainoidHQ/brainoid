import { usePass } from '@brainoid/account';
import { openDatabase } from './db/client.ts';
import { parseDatabaseEnv, parseSyncEnv } from './env.ts';
import { AppError } from './http/errors.ts';
import { LIMITS, scaleLimits } from './limits/limits.ts';
import { log, run } from './log.ts';
import { SyncServer } from './sync/server.ts';

run(async () => {
  const env = parseSyncEnv(process.env);
  const database = await openDatabase(parseDatabaseEnv(process.env));
  const server = new SyncServer({
    database,
    async admit(ticket) {
      const login = await usePass(database.db, 'sync', ticket);
      if (login && env.SIGN_IN_PROVIDERS.includes(login.provider)) return login;
      throw new AppError('unauthenticated', 'ログインしてください');
    },
    version: env.APP_VERSION,
    policy: env,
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
