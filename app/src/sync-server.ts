import { LIMITS, scaleLimits, usePass } from '@brainoid/account-core';
import { SyncServer } from '@brainoid/notes-sync';
import { AppError, log, openDatabase, parseDatabaseEnv, run } from '@brainoid/shared-server';
import { parseSyncEnv } from './parts/env.ts';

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
