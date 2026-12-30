import { readWhen } from '@brainoid/document';
import { and, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { Database, Queryable } from '../db/client.ts';
import { agentArrivals, agentRuns, agents, pages, projects } from '../db/schema.ts';
import { log } from '../log.ts';
import { triggerOf } from '../pages/arrivals.ts';
import { agentStatus, planNext, readAgentPage, startRun } from './agents.ts';
import { nextArrival } from './arrivals.ts';
import {
  type AskingDependencies,
  agentBudget,
  announce,
  DOLLAR,
  finishRun,
  giveUpAbandoned,
  lockBudget,
  type Run,
} from './runs.ts';

/** 時刻が来たか、待っていたことがページに起きたエージェントを、働かせる。 */

const HOUR = 3_600_000;
const DUE_MAX = 1_000;
/** 記録を作ったのに、これだけたっても始まっていない仕事は、渡し損ねたとみなして渡し直す。 */
const UNSENT = sql`now() - interval '1 minute'`;

/**
 * 1分ごとに呼ばれる。時刻の来たエージェントを1回ずつ働かせ、次の時刻に進める。
 * ページに起きることを待っているエージェントは、そのページごとに働かせる。
 * 同時に2回呼ばれても、止まっていた間に何回分が過ぎていても、働くのは1回だけ。
 */
export async function runDueAgents(
  { db, env, enqueue }: AskingDependencies,
  now = new Date(),
): Promise<number> {
  if (!enqueue) return 0;
  await giveUpAbandoned(db);
  const due = await db
    .select({ pageId: agents.pageId })
    .from(agents)
    .where(lte(agents.nextRunAt, now))
    .orderBy(agents.nextRunAt)
    .limit(DUE_MAX);
  const started: string[] = [];
  for (const { pageId } of due) {
    const run = await takeTurn(db, env, pageId, now).catch(async (err: unknown) => {
      // 1つの失敗で、ほかのエージェントまで止めない。毎分つまずき続けないように、間も空ける。
      log.error({ err, pageId }, 'エージェントを動かせませんでした。1時間後に、もう一度試します');
      const later = new Date(now.getTime() + HOUR);
      await db.update(agents).set({ nextRunAt: later }).where(eq(agents.pageId, pageId));
      return null;
    });
    if (!run) continue;
    started.push(run.id);
    await announce(db, run);
  }
  for (const run of await startArrivals(db, env)) started.push(run.id);

  const unsent = await db
    .select()
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.question, ''),
        eq(agentRuns.status, 'waiting'),
        or(inArray(agentRuns.id, started), lte(agentRuns.createdAt, UNSENT)),
      ),
    )
    .limit(DUE_MAX);
  for (const run of unsent) {
    await enqueue(run).catch((err: unknown) =>
      log.error(
        { err, runId: run.id },
        'エージェントの仕事を渡せませんでした。次の回に渡し直します',
      ),
    );
  }
  return started.length;
}

/** エージェントのページもプロジェクトも削除されておらず、AIを使う設定になっているか。 */
async function isInUse(tx: Queryable, agentPageId: string): Promise<boolean> {
  const [place] = await tx
    .select({ id: pages.id })
    .from(pages)
    .innerJoin(projects, and(eq(projects.id, pages.projectId), isNull(projects.deletedAt)))
    .where(and(eq(pages.id, agentPageId), isNull(pages.deletedAt), eq(projects.aiEnabled, true)));
  return place !== undefined;
}

/** 1つのエージェントの番を進める。働かせるなら、その記録を返す。 */
async function takeTurn(
  db: Database,
  env: AskingDependencies['env'],
  pageId: string,
  now: Date,
): Promise<Run | null> {
  return db.transaction(async (tx) => {
    const [agent] = await tx
      .select()
      .from(agents)
      .where(and(eq(agents.pageId, pageId), lte(agents.nextRunAt, now)))
      .for('update', { skipLocked: true });
    if (!agent) return null;
    // 承認した文章から予定を読む。いまの指示が変わっていても、予定だけは進めておく。
    const next = planNext(readWhen(agent.approvedText), agent.timeZone, now);
    const moveOn = () =>
      tx.update(agents).set({ nextRunAt: next }).where(eq(agents.pageId, pageId));

    const status =
      (await isInUse(tx, pageId)) &&
      (await agentStatus(tx, agent, await readAgentPage(tx, pageId)));
    if (status !== 'active' || !agent.approvedBy) {
      await moveOn();
      return null;
    }

    await lockBudget(tx);
    const budget = await agentBudget(tx, env, agent.approvedBy);
    // 番を進めずに、次の回にもう一度確かめる。
    if (budget === 'wait') return null;
    await moveOn();
    if (budget !== 'open') {
      // 黙って休まず、なぜ働かなかったかを残す。
      const run = await startRun(tx, agent, agent.approvedBy, 0);
      if (run) await finishRun(tx, run, { status: 'failed', problem: 'limit', cost: 0 });
      return null;
    }
    return startRun(tx, agent, agent.approvedBy, env.AI_AGENT_RUN_USD * DOLLAR);
  });
}

// ---- ページに起きたことで動かす ----

/** 待っているページがあるエージェントを、費用の上限の中で働かせる。始められない分は、次の回まで残す。 */
async function startArrivals(db: Database, env: AskingDependencies['env']): Promise<Run[]> {
  const started: Run[] = [];
  const waiting = await db
    .selectDistinct({ agentId: agentArrivals.agentId })
    .from(agentArrivals)
    .where(isNull(agentArrivals.startedAt))
    .limit(DUE_MAX);
  for (const { agentId } of waiting) {
    try {
      for (;;) {
        const run = await takeArrival(db, env, agentId);
        if (!run) break;
        started.push(run);
        await announce(db, run);
      }
    } catch (err) {
      log.error({ err, pageId: agentId }, 'ページに起きたことで、エージェントを動かせませんでした');
    }
  }
  return started;
}

/** 待っているページを1つ選び、その記録を返す。指示が変わって休んでいる間は、承認し直すまで待たせる。 */
async function takeArrival(
  db: Database,
  env: AskingDependencies['env'],
  agentPageId: string,
): Promise<Run | null> {
  return db.transaction(async (tx) => {
    const [agent] = await tx
      .select()
      .from(agents)
      .where(eq(agents.pageId, agentPageId))
      // 索引を作る側は、ページを押さえたまま、このエージェントの列に並べる。互いに待ち合わない強さで押さえる。
      .for('no key update', { skipLocked: true });
    const trigger = agent ? triggerOf(agent) : null;
    if (!agent?.approvedBy || !trigger) return null;
    if (!(await isInUse(tx, agentPageId))) return null;
    if ((await agentStatus(tx, agent, await readAgentPage(tx, agentPageId))) !== 'active') {
      return null;
    }
    const arrival = await nextArrival(tx, agentPageId, trigger);
    if (!arrival) return null;

    await lockBudget(tx);
    if ((await agentBudget(tx, env, agent.approvedBy)) !== 'open') return null;
    const cost = env.AI_AGENT_RUN_USD * DOLLAR;
    const run = await startRun(tx, agent, agent.approvedBy, cost, arrival);
    if (!run) return null;
    await tx
      .update(agentArrivals)
      .set({ startedAt: new Date() })
      .where(and(eq(agentArrivals.agentId, agentPageId), eq(agentArrivals.pageId, arrival.pageId)));
    return run;
  });
}
