import type { BalanceEnv } from '@brainoid/account-core';
import { optional } from '@brainoid/shared-server';
import { z } from 'zod';

/** Notesの設定。AIに働いてもらうサーバーと、その費用の上限。残高の決まりは、Accountの設定にある。 */

const dollars = z.coerce.number().nonnegative();

const queueName = z.string().regex(/^projects\/[^/]+\/locations\/[^/]+\/queues\/[^/]+$/);

export const askingShape = {
  /** AIを動かすサーバー。なければ、AIは使えない。 */
  WORKER_URL: optional(z.url()),
  /** 仕事を渡す列（Cloud Tasks）。なければ、WORKER_URLを直接呼ぶ。 */
  TASK_QUEUE: optional(queueName),
  /** エージェントの仕事の列。朝に集中しても、人への返事を待たせないように分ける。 */
  AGENT_TASK_QUEUE: optional(queueName),
  /** 列がworkerを呼ぶときに名乗る、サービスアカウント。 */
  TASK_ACCOUNT: optional(z.email()),
  /** 返事1つに使ってよい上限。超えそうになったら、調べるのをやめて答える。 */
  AI_REPLY_USD: dollars.default(0.3),
  /** エージェントの、1回の上限。 */
  AI_AGENT_RUN_USD: dollars.default(0.5),
  /**
   * ノートを自動で整える機能を、出すか。offなら、設定のスイッチも出ず、オンにしたプロジェクトでも動かない。
   * 正しく整えられるかを、本物のAIで測ってからonにする（docs/development.md）。
   */
  AI_TIDYING: z.enum(['off', 'on']).default('off'),
  /** 自動で整える1回の上限。1日と1か月の上限は、自動で動くエージェントと合わせて数える。 */
  AI_TIDY_RUN_USD: dollars.default(0.02),
};
export type AskingEnv = z.infer<z.ZodObject<typeof askingShape>> & BalanceEnv;

/** 列の設定が半端だと、頼んだ仕事が、だれにも渡らないまま残る。 */
export function withWholeQueue<T extends z.infer<z.ZodObject<typeof askingShape>>>(env: T): T {
  const parts = [env.TASK_QUEUE, env.AGENT_TASK_QUEUE, env.TASK_ACCOUNT];
  if (parts.some(Boolean) && !(parts.every(Boolean) && env.WORKER_URL)) {
    throw new Error(
      'TASK_QUEUE、AGENT_TASK_QUEUE、TASK_ACCOUNT、WORKER_URL は、そろえて設定してください',
    );
  }
  return env;
}
