import { setTimeout as sleep } from 'node:timers/promises';
import type { ReplyProblem } from '@brainoid/notes-contract';
import type { Database } from '@brainoid/shared-server';
import { log } from '@brainoid/shared-server';
import { ModelError } from './model.ts';
import type { Usage } from './pricing.ts';
import { type Run, renewRun } from './runs.ts';
import type { Talk } from './talk.ts';

/** 本文には書かず、頼んだ人の画面にだけ見せる仕事の、進め方。変更案とチャットで使う。 */

/** 届いた文字を、見せられるようにする間隔。 */
const SAVE_INTERVAL_MS = 500;

interface PrivateTalkOptions {
  talk: Talk;
  /** これを止めると、AIとのやり取りも止まる。talkに渡したものと同じにする。 */
  stopping: AbortController;
  timeout: AbortSignal;
  /** ここまでに届いた文章。 */
  read(): string;
  save(text: string): Promise<unknown>;
}

export interface PrivateTalkResult {
  isStopped: boolean;
  problem: ReplyProblem | null;
  usage: Usage;
  cost: number;
}

/** 書いている途中の文章を見せながら、最後まで進める。やめるように頼まれたら、そこで止まる。 */
export async function runInPrivate(
  db: Database,
  run: Run,
  { talk, stopping, timeout, read, save }: PrivateTalkOptions,
): Promise<PrivateTalkResult> {
  const ending = new AbortController();
  const show = async () => {
    let shown = '';
    for (;;) {
      await sleep(SAVE_INTERVAL_MS, undefined, { signal: ending.signal }).catch(() => {});
      if (ending.signal.aborted) return;
      const { stopRequested } = await renewRun(db, run.id);
      if (stopRequested) return stopping.abort();
      const text = read();
      if (text !== shown) await save(text);
      shown = text;
    }
  };
  const showing = show().catch((err: unknown) => {
    log.warn({ err, runId: run.id }, '途中までの文章を表示できませんでした');
  });

  let problem: ReplyProblem | null = null;
  try {
    problem = await talk.run();
  } catch (error) {
    if (error instanceof ModelError) {
      problem = error.problem;
      log.warn({ err: error, runId: run.id }, 'AIを呼び出せませんでした');
    } else if (stopping.signal.aborted) problem = null;
    else if (timeout.aborted) problem = 'too_long';
    else throw error;
  } finally {
    ending.abort();
    await showing;
  }
  const isStopped = stopping.signal.aborted;
  return { isStopped, problem: isStopped ? null : problem, usage: talk.total(), cost: talk.cost() };
}
