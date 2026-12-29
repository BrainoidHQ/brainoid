import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ProjectSummary, ReplyProblem, Rewrite, RewriteRequest } from '@brainoid/contract';
import { tidyRewrite } from '@brainoid/document';
import { and, eq } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { agentRuns, rewrites } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { log } from '../log.ts';
import { getPage } from '../pages/pages.ts';
import { requireAi } from './agents.ts';
import { readText } from './context.ts';
import { type Model, ModelError } from './model.ts';
import { buildRewritePrompt, REWRITE_SYSTEM } from './prompt.ts';
import {
  type AskingDependencies,
  DOLLAR,
  giveUpAbandoned,
  handOver,
  listActive,
  lockBudget,
  type Run,
  type RunResult,
  renewRun,
  requireBudget,
  requireRoom,
} from './runs.ts';
import { Talk } from './talk.ts';
import type { Place } from './work.ts';

/**
 * 選んだ文章を、AIが直した案を作る。
 *
 * ここでは本文に触らない。案は頼んだ人にだけ見せ、その人が選んだら、その人の編集として本文に入る。
 */

/** 押した人が、画面の前で待っている。 */
const TIME_LIMIT_MS = 90_000;
/** 届いた文字を、見せられるようにする間隔。 */
const SHOW_INTERVAL_MS = 500;
/** 言葉づかいを合わせるために渡す、前後の文章の量。 */
const AROUND_CHARACTERS = 6_000;

const toRewrite = (run: Run, text: string): Rewrite => ({
  id: run.id,
  status: run.status,
  problem: run.problem,
  text,
});

export async function requestRewrite(
  deps: AskingDependencies,
  project: ProjectSummary,
  userId: string,
  pageId: string,
  request: RewriteRequest,
): Promise<Rewrite> {
  const { db, env } = deps;
  const enqueue = requireAi(deps, project);
  await getPage(db, project, pageId);
  const run = await db.transaction(async (tx) => {
    await lockBudget(tx);
    await giveUpAbandoned(tx);
    requireRoom(await listActive(tx, project.id));
    await requireBudget(tx, env, project.id);
    const [created] = await tx
      .insert(agentRuns)
      .values({
        projectId: project.id,
        pageId,
        userId,
        question: randomUUID(),
        purpose: 'rewrite',
        cost: env.AI_REPLY_USD * DOLLAR,
      })
      .returning();
    const run = created as Run;
    await tx.insert(rewrites).values({ runId: run.id, request });
    return run;
  });
  await handOver(db, enqueue, run);
  return toRewrite(run, '');
}

/** 頼んだ人のものだけを探す。ほかの人には、あることも知らせない。 */
const isOwn = (project: ProjectSummary, userId: string, pageId: string, rewriteId: string) =>
  and(
    eq(agentRuns.id, rewriteId),
    eq(agentRuns.projectId, project.id),
    eq(agentRuns.pageId, pageId),
    eq(agentRuns.userId, userId),
    eq(agentRuns.purpose, 'rewrite'),
  );

export async function getRewrite(
  db: Database,
  project: ProjectSummary,
  userId: string,
  pageId: string,
  rewriteId: string,
): Promise<Rewrite> {
  await giveUpAbandoned(db);
  const [found] = await db
    .select({ run: agentRuns, text: rewrites.result })
    .from(agentRuns)
    .innerJoin(rewrites, eq(rewrites.runId, agentRuns.id))
    .where(isOwn(project, userId, pageId, rewriteId));
  if (!found) throw new AppError('not_found', 'この変更案は、もうありません');
  return toRewrite(found.run, found.text);
}

/** 決めたか、やめたので、案を消す。書いている途中なら、そこで止める。 */
export async function dropRewrite(
  db: Database,
  project: ProjectSummary,
  userId: string,
  pageId: string,
  rewriteId: string,
): Promise<void> {
  const [run] = await db
    .update(agentRuns)
    .set({ stopRequested: true })
    .where(isOwn(project, userId, pageId, rewriteId))
    .returning({ id: agentRuns.id });
  if (run) await db.delete(rewrites).where(eq(rewrites.runId, run.id));
}

// ---- 働く側 ----

export async function rewrite(
  db: Database,
  model: Model,
  run: Run,
  { page }: Place,
): Promise<RunResult> {
  const [asked] = await db.select().from(rewrites).where(eq(rewrites.runId, run.id));
  if (!asked) return { status: 'stopped', cost: 0 };
  const { order, text, isPart } = asked.request;
  const around = aroundOf((await readText(db, page.id, Number.POSITIVE_INFINITY)).text, text);

  let written = '';
  const stopping = new AbortController();
  const signal = AbortSignal.any([stopping.signal, AbortSignal.timeout(TIME_LIMIT_MS)]);
  const talk = new Talk({
    model,
    system: REWRITE_SYSTEM,
    prompt: buildRewritePrompt({ title: page.title, around, text, isPart, order }),
    tools: [],
    limit: run.cost,
    turnsMax: 1,
    signal,
    onText: (part) => {
      written += part;
    },
    runTool: async () => 'その道具はありません。',
  });

  const showing = showAsWritten(db, run, () => written, stopping);
  let problem: ReplyProblem | null = null;
  try {
    problem = await talk.run();
  } catch (error) {
    if (error instanceof ModelError) {
      problem = error.problem;
      log.warn({ err: error, runId: run.id }, '文章を直すAIを、呼び出せませんでした');
    } else if (!signal.aborted) throw error;
    else if (!stopping.signal.aborted) problem = 'too_long';
  } finally {
    await showing.end();
  }

  const spent = { usage: talk.total(), cost: talk.cost() };
  if (stopping.signal.aborted) return { status: 'stopped', ...spent };
  const request = order.action === 'custom' ? order.request : '';
  // 途中までの文章に置き換えると、残りが消えてしまう。終わりまで書けたものだけを、案にする。
  const result = problem ? '' : tidyRewrite(written, text, request);
  await db.update(rewrites).set({ result }).where(eq(rewrites.runId, run.id));
  if (!problem && !result) problem = 'busy';
  return { status: problem ? 'failed' : 'done', problem, ...spent };
}

/** 書いている途中の文章を見せながら、やめるように頼まれていないかを見る。 */
function showAsWritten(db: Database, run: Run, read: () => string, stopping: AbortController) {
  const ending = new AbortController();
  const show = async () => {
    let shown = '';
    while (!ending.signal.aborted) {
      await sleep(SHOW_INTERVAL_MS, undefined, { signal: ending.signal }).catch(() => {});
      if (ending.signal.aborted) return;
      const { stopRequested } = await renewRun(db, run.id);
      if (stopRequested) return stopping.abort();
      const result = read();
      if (result === shown) continue;
      shown = result;
      await db.update(rewrites).set({ result }).where(eq(rewrites.runId, run.id));
    }
  };
  const work = show().catch((err: unknown) => {
    log.warn({ err, runId: run.id }, '書きかけの変更案を見せられませんでした');
  });
  return {
    end: async () => {
      ending.abort();
      await work;
    },
  };
}

/** ページのうち、選んだ文章の近くだけ。見つからなければ、先頭から。 */
export function aroundOf(page: string, text: string): string {
  if (page.length <= AROUND_CHARACTERS) return page;
  const first = text.trim().split('\n', 1)[0] ?? '';
  const at = Math.max(0, page.indexOf(first)) + text.length / 2;
  const from = Math.max(
    0,
    Math.min(Math.floor(at - AROUND_CHARACTERS / 2), page.length - AROUND_CHARACTERS),
  );
  const to = from + AROUND_CHARACTERS;
  return `${from > 0 ? '（前略）\n' : ''}${page.slice(from, to)}${to < page.length ? '\n（後略）' : ''}`;
}
