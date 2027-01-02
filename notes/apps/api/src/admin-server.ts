import { serve } from '@hono/node-server';
import { createOperatorVerifier } from './auth/iap.ts';
import { openDatabase } from './db/client.ts';
import { parseAdminEnv, parseDatabaseEnv } from './env.ts';
import { createAdminApp } from './http/admin.ts';
import { log, run } from './log.ts';

run(async () => {
  const env = parseAdminEnv(process.env);
  const audience = env.IAP_AUDIENCE;
  const database = await openDatabase(parseDatabaseEnv(process.env));
  // 手元には入口がない。1人目の運営する人が使っていることにして、ほかのコンピューターからは、つながせない。
  const verify = audience
    ? createOperatorVerifier({ audience })
    : async () => env.ADMIN_EMAILS[0] ?? '';

  const server = serve(
    {
      fetch: createAdminApp({ db: database.db, verify, env }).fetch,
      port: env.PORT,
      ...(audience ? {} : { hostname: '127.0.0.1' }),
    },
    ({ port }) => log.info({ port, version: env.APP_VERSION }, '管理画面のサーバーが起動しました'),
  );

  process.once('SIGTERM', () => {
    log.info('停止します');
    server.close(() => {
      void database.close().finally(() => process.exit(0));
    });
  });
});
