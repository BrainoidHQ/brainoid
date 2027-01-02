import { log } from '@brainoid/shared-server';
import { GoogleAuth } from 'google-auth-library';
import type { AskingEnv } from '../env.ts';
import type { Run } from './runs.ts';

/** AIの仕事を、workerに渡す。同じ仕事を2回渡しても、1つになる。渡せなければ例外になる。 */
export type Enqueue = (run: Pick<Run, 'id' | 'question'>) => Promise<void>;

/** workerの制限時間（1回の仕事の上限）より、少し長く待つ。 */
const DEADLINE = '600s';
const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

export function createQueue(env: AskingEnv, auth?: Pick<GoogleAuth, 'request'>): Enqueue | null {
  const { WORKER_URL: worker, TASK_QUEUE, AGENT_TASK_QUEUE, TASK_ACCOUNT: account } = env;
  if (!worker) return null;
  const urlOf = (runId: string) => new URL(`/runs/${runId}`, worker).href;
  if (TASK_QUEUE && AGENT_TASK_QUEUE && account) {
    const google = auth ?? new GoogleAuth({ scopes: SCOPE });
    // 予定の時刻に働く分は、人が返事を待っている分とは、別の列に並べる。
    const queueOf = (run: Pick<Run, 'question'>) =>
      run.question === '' ? AGENT_TASK_QUEUE : TASK_QUEUE;
    return throughCloudTasks(google, queueOf, account, new URL(worker).origin, urlOf);
  }

  // 手元では列を使わず、その場で渡す。返事が書き終わるのは待たない。
  return async ({ id: runId }) => {
    void fetch(urlOf(runId), { method: 'POST' })
      .then((response) => {
        if (!response.ok) log.error({ runId, status: response.status }, 'AIの処理に失敗しました');
      })
      .catch((err: unknown) => log.error({ err, runId }, 'AIのサーバーに処理を渡せませんでした'));
  };
}

/** 列に入れておけば、workerが落ちても、あとでもう一度渡される。 */
function throughCloudTasks(
  auth: Pick<GoogleAuth, 'request'>,
  queueOf: (run: Pick<Run, 'question'>) => string,
  account: string,
  audience: string,
  urlOf: (runId: string) => string,
): Enqueue {
  return async (run) => {
    const { id: runId } = run;
    const queue = queueOf(run);
    await auth.request({
      url: `https://cloudtasks.googleapis.com/v2/${queue}/tasks`,
      method: 'POST',
      timeout: 10_000,
      data: {
        task: {
          // 同じ番号の仕事は、2回入れても1つになる。
          name: `${queue}/tasks/${runId}`,
          dispatchDeadline: DEADLINE,
          httpRequest: {
            url: urlOf(runId),
            httpMethod: 'POST',
            oidcToken: { serviceAccountEmail: account, audience },
          },
        },
      },
      // 409は、同じ仕事がもう入っている、という返事。
      validateStatus: (status) => (status >= 200 && status < 300) || status === 409,
    });
  };
}

/** ノートを、自動で整えるか。 */
export const canTidy = (
  { AI_TIDYING }: Pick<AskingEnv, 'AI_TIDYING'>,
  enqueue: Enqueue | null,
): boolean => enqueue !== null && AI_TIDYING === 'on';
