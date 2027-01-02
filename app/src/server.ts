import { createVerifier } from '@brainoid/account-api';
import { log, openDatabase, parseDatabaseEnv, run } from '@brainoid/shared-server';
import { serve } from '@hono/node-server';
import { parseServerEnv } from './parts/env.ts';
import { createApp } from './parts/site.ts';

run(async () => {
  const env = parseServerEnv(process.env);
  const database = await openDatabase(parseDatabaseEnv(process.env));
  const verify = createVerifier({
    projectId: env.AUTH_PROJECT_ID,
    emulatorUrl: env.AUTH_EMULATOR_URL,
    providers: env.SIGN_IN_PROVIDERS,
  });

  const server = serve(
    { fetch: createApp({ db: database.db, verify, env }).fetch, port: env.PORT },
    ({ port }) => log.info({ port, version: env.APP_VERSION }, '起動しました'),
  );

  // Cloud Runは止める前にSIGTERMを送り、10秒待つ。受け付けた分を返してから終わる。
  process.once('SIGTERM', () => {
    log.info('停止します');
    server.close(() => {
      void database.close().finally(() => process.exit(0));
    });
  });
});
