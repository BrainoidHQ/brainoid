import { readWhen } from '@brainoid/document';
import { and, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { Database, Queryable } from '../db/client.ts';
import { agentArrivals, agentRuns, agents, notes, projects } from '../db/schema.ts';
import { log } from '../log.ts';
import { forgetArrivals, triggerOf } from '../notes/arrivals.ts';
import { type ApprovedAgent, agentStatus, planNext, readAgentNote, startRun } from './agents.ts';
import { nextArrival } from './arrivals.ts';
import {
  type AskingDependencies,
  announce,
  DOLLAR,
  finishRun,
  giveUpAbandoned,
  lockBudget,
  type Run,
  reserve,
} from './runs.ts';
import { startTidying } from './tidy-work.ts';

/** 時刻が来たか、待っていたことがノートに起きたエージェントを、働かせる。 */

const HOUR = 3_600_000;
const DUE_MAX = 1_000;
/** 記録を作ったのに、これだけたっても始まっていない仕事は、渡し損ねたとみなして渡し直す。 */
const UNSENT = sql`now() - interval '1 minute'`;

/**
 * 1分ごとに呼ばれる。時刻の来たエージェントを1回ずつ働かせ、次の時刻に進める。
 * ノートに起きることを待っているエージェントは、そのノートごとに働かせる。
 * 書く手の止まったノートを自動で整えるのも、ここから始める。
 * 同時に2回呼ばれても、止まっていた間に何回分が過ぎていても、働くのは1回だけ。
 */
export async function runDueAgents(
  { db, env, enqueue }: AskingDependencies,
  now = new Date(),
): Promise<number> {
  if (!enqueue) return 0;
  await giveUpAbandoned(db);
  const due = await db
    .select({ noteId: agents.noteId })
    .from(agents)
    .where(lte(agents.nextRunAt, now))
    .orderBy(agents.nextRunAt)
    .limit(DUE_MAX);
  const started: string[] = [];
  for (const { noteId } of due) {
    const run = await takeTurn(db, env, noteId, now).catch(async (err: unknown) => {
      // 1つの失敗で、ほかのエージェントまで止めない。毎分つまずき続けないように、間も空ける。
      log.error({ err, noteId }, 'エージェントを実行できませんでした。1時間後に再試行します');
      const later = new Date(now.getTime() + HOUR);
      await db.update(agents).set({ nextRunAt: later }).where(eq(agents.noteId, noteId));
      return null;
    });
    if (!run) continue;
    started.push(run.id);
    await announce(db, run);
  }
  for (const run of await startArrivals(db, env)) started.push(run.id);
  for (const run of await startTidying(db, env, now)) started.push(run.id);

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
        'エージェントの処理を登録できませんでした。次回に再試行します',
      ),
    );
  }
  return started.length;
}

/** 自動で動く1回分を取り置く。費用は、承認した人の残高から、その人が決めた月の上限の中で引く。 */
const reserveTurn = async (tx: Queryable, env: AskingDependencies['env'], approvedBy: string) => {
  await lockBudget(tx);
  return reserve(tx, env, {
    payerId: approvedBy,
    use: 'agent',
    isAuto: true,
    wanted: env.AI_AGENT_RUN_USD * DOLLAR,
  });
};

/** 費用が足りずに休んだことを残す。黙って休むと、なぜ働かなかったかがわからない。 */
async function recordRest(
  tx: Queryable,
  agent: ApprovedAgent & { approvedBy: string },
  about?: Parameters<typeof startRun>[4],
): Promise<void> {
  const run = await startRun(
    tx,
    agent,
    agent.approvedBy,
    { payerId: agent.approvedBy, cost: 0 },
    about,
  );
  if (run) await finishRun(tx, run, { status: 'failed', problem: 'limit', cost: 0 });
}

/** エージェントのノートもプロジェクトも削除されておらず、AIを使う設定になっているか。 */
async function isInUse(tx: Queryable, agentNoteId: string): Promise<boolean> {
  const [place] = await tx
    .select({ id: notes.id })
    .from(notes)
    .innerJoin(projects, and(eq(projects.id, notes.projectId), isNull(projects.deletedAt)))
    .where(and(eq(notes.id, agentNoteId), isNull(notes.deletedAt), eq(projects.aiEnabled, true)));
  return place !== undefined;
}

/** 1つのエージェントの番を進める。働かせるなら、その記録を返す。 */
async function takeTurn(
  db: Database,
  env: AskingDependencies['env'],
  noteId: string,
  now: Date,
): Promise<Run | null> {
  return db.transaction(async (tx) => {
    const [agent] = await tx
      .select()
      .from(agents)
      .where(and(eq(agents.noteId, noteId), lte(agents.nextRunAt, now)))
      .for('update', { skipLocked: true });
    if (!agent) return null;
    // 承認した文章から予定を読む。いまの指示が変わっていても、予定だけは進めておく。
    const next = planNext(readWhen(agent.approvedText), agent.timeZone, now);
    const moveOn = () =>
      tx.update(agents).set({ nextRunAt: next }).where(eq(agents.noteId, noteId));

    const status =
      (await isInUse(tx, noteId)) &&
      (await agentStatus(tx, agent, await readAgentNote(tx, noteId)));
    const { approvedBy } = agent;
    if (status !== 'active' || !approvedBy) {
      await moveOn();
      return null;
    }

    const budget = await reserveTurn(tx, env, approvedBy);
    // 番を進めずに、次の回にもう一度確かめる。
    if (budget.state === 'wait' || budget.state === 'paused') return null;
    await moveOn();
    if (budget.state !== 'open') {
      await recordRest(tx, { ...agent, approvedBy });
      return null;
    }
    return startRun(tx, agent, approvedBy, budget.reserved);
  });
}

// ---- ノートに起きたことで動かす ----

/**
 * 待っているノートがあるエージェントを、費用の上限の中で働かせる。
 * 1日の上限に達したか、ほかの仕事が終わるのを待つだけなら、次の回まで残す。
 */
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
      log.error(
        { err, noteId: agentId },
        'ノートの変更をきっかけにしたエージェントを実行できませんでした',
      );
    }
  }
  return started;
}

/**
 * 待っているノートを1つ選び、その記録を返す。指示が変わって休んでいる間は、承認し直すまで待たせる。
 * 残高か月の上限が足りなければ、待っている分をあきらめる。足したとたんに、たまった分がまとめて引かれないようにする。
 */
async function takeArrival(
  db: Database,
  env: AskingDependencies['env'],
  agentNoteId: string,
): Promise<Run | null> {
  return db.transaction(async (tx) => {
    const [agent] = await tx
      .select()
      .from(agents)
      .where(eq(agents.noteId, agentNoteId))
      // 索引を作る側は、ノートを押さえたまま、このエージェントの列に並べる。互いに待ち合わない強さで押さえる。
      .for('no key update', { skipLocked: true });
    const trigger = agent ? triggerOf(agent) : null;
    const approvedBy = agent?.approvedBy;
    if (!approvedBy || !trigger) return null;
    if (!(await isInUse(tx, agentNoteId))) return null;
    if ((await agentStatus(tx, agent, await readAgentNote(tx, agentNoteId))) !== 'active') {
      return null;
    }
    const arrival = await nextArrival(tx, agentNoteId, trigger);
    if (!arrival) return null;

    const budget = await reserveTurn(tx, env, approvedBy);
    if (['wait', 'day', 'paused'].includes(budget.state)) return null;
    if (budget.state !== 'open') {
      await forgetArrivals(tx, agentNoteId);
      // ノートが変わるたびに同じことを並べないように、休み始めたときだけ残す。
      if (!(await isResting(tx, agentNoteId))) {
        await recordRest(tx, { ...agent, approvedBy }, arrival);
      }
      return null;
    }
    const run = await startRun(tx, agent, approvedBy, budget.reserved, arrival);
    if (!run) return null;
    await tx
      .update(agentArrivals)
      .set({ startedAt: new Date() })
      .where(and(eq(agentArrivals.agentId, agentNoteId), eq(agentArrivals.noteId, arrival.noteId)));
    return run;
  });
}

/** 前の回も、費用が足りずに休んでいたか。 */
async function isResting(tx: Queryable, agentNoteId: string): Promise<boolean> {
  const [last] = await tx
    .select({ problem: agentRuns.problem })
    .from(agentRuns)
    .where(and(eq(agentRuns.agentId, agentNoteId), isNull(agentRuns.checked)))
    .orderBy(desc(agentRuns.createdAt))
    .limit(1);
  return last?.problem === 'limit';
}
