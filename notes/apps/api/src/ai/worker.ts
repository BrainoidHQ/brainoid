import { Hono } from 'hono';
import { z } from 'zod';
import { log } from '../log.ts';
import type { Ears } from '../recordings/minutes.ts';
import type { Model } from './model.ts';
import type { FindPicture } from './pictures.ts';
import type { AskingDependencies } from './runs.ts';
import type { TidyingModel } from './tidy-work.ts';
import { runDueAgents } from './turns.ts';
import { work } from './work.ts';

/**
 * AIの仕事を受け取る窓口。外からは呼べず、Cloud TasksとCloud Schedulerだけが呼ぶ
 * （Cloud Runの権限で守る）。200以外を返すと、少し待ってから、もう一度同じものを渡してくる。
 */
export function createWorker(
  options: AskingDependencies & {
    model: Model;
    tidying?: TidyingModel;
    findPicture?: FindPicture;
    ears?: Ears | null;
    version: string;
  },
): Hono {
  const { db, model, tidying, findPicture, ears, version } = options;
  return new Hono()
    .get('/health', (c) => c.json({ ok: true, version }))
    .post('/runs/:runId', async (c) => {
      const runId = z.uuid().safeParse(c.req.param('runId'));
      if (!runId.success) return c.json({ ok: false }, 404);
      try {
        const result = await work(db, model, runId.data, findPicture, ears, tidying);
        return c.json({ ok: result === 'finished' }, result === 'finished' ? 200 : 503);
      } catch (err) {
        log.error({ err, runId: runId.data }, 'AIの仕事が、思わぬところで止まりました');
        return c.json({ ok: false }, 500);
      }
    })
    .post('/tick', async (c) => {
      try {
        return c.json({ ok: true, started: await runDueAgents(options) });
      } catch (err) {
        log.error({ err }, '時刻の来たエージェントを調べられませんでした');
        return c.json({ ok: false }, 500);
      }
    });
}
