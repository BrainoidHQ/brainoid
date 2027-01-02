import { openDrive } from '@brainoid/drive';
import { serve } from '@hono/node-server';
import { createClaude } from './ai/claude.ts';
import { findPicture } from './ai/pictures.ts';
import { createQueue } from './ai/queue.ts';
import { createStandIn, standInPicture } from './ai/stand-in.ts';
import { createWorker } from './ai/worker.ts';
import { openDatabase } from './db/client.ts';
import { parseDatabaseEnv, parseWorkerEnv } from './env.ts';
import { driveSettings } from './files/space.ts';
import { log, run } from './log.ts';
import { createListener } from './recordings/listening.ts';
import { createStandInListener } from './recordings/stand-in.ts';
import { createTranscriber } from './recordings/transcribing.ts';

const TICK_MS = 60_000;

run(async () => {
  const env = parseWorkerEnv(process.env);
  const createModel = (model: string) =>
    env.AI_PROVIDER === 'stand-in'
      ? createStandIn()
      : createClaude({
          model,
          location: env.AI_LOCATION,
          ...(env.AI_PROVIDER === 'anthropic'
            ? {
                provider: env.AI_PROVIDER,
                organizationId: env.ANTHROPIC_ORGANIZATION_ID,
                federationRuleId: env.ANTHROPIC_FEDERATION_RULE_ID,
                serviceAccountId: env.ANTHROPIC_SERVICE_ACCOUNT_ID,
                workspaceId: env.ANTHROPIC_WORKSPACE_ID,
              }
            : { provider: env.AI_PROVIDER, projectId: env.AI_PROJECT_ID }),
        });
  const model = createModel(env.AI_MODEL);
  const database = await openDatabase(parseDatabaseEnv(process.env));
  const enqueue = createQueue(env);
  const opened = openDrive(driveSettings(env));
  const listener =
    env.AI_PROVIDER === 'stand-in'
      ? createStandInListener()
      : createListener(
          createTranscriber({
            model: env.TRANSCRIBE_MODEL,
            location: env.TRANSCRIBE_LOCATION,
            projectId: env.AI_PROJECT_ID,
          }),
        );
  const app = createWorker({
    db: database.db,
    env,
    enqueue,
    model,
    tidying: { model: createModel(env.AI_TIDY_MODEL), effort: env.AI_TIDY_EFFORT },
    findPicture: env.AI_PROVIDER === 'stand-in' ? standInPicture : findPicture,
    ears: opened && { listener, drive: opened.drive },
    version: env.APP_VERSION,
  });
  const server = serve({ fetch: app.fetch, port: env.PORT }, ({ port }) =>
    log.info({ port, version: env.APP_VERSION, model: model.name }, 'AIのサーバーが起動しました'),
  );

  // 本番では、Cloud Schedulerが1分ごとに呼ぶ。手元では、自分で時計を見る。
  const ticking =
    enqueue && !env.TASK_QUEUE
      ? setInterval(() => void app.request('/tick', { method: 'POST' }), TICK_MS)
      : undefined;

  // 書いている途中の返事を、終わらせてから止まる。間に合わなければ、列が別のサーバーに渡し直す。
  process.once('SIGTERM', () => {
    log.info('停止します');
    clearInterval(ticking);
    server.close(() => {
      void database.close().finally(() => process.exit(0));
    });
  });
});
