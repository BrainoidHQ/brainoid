import {
  type Agent,
  type AgentRun,
  type AgentStatus,
  nextRunAt,
  type ProjectSummary,
  parseSchedule,
  SCHEDULE_EXAMPLES,
} from '@brainoid/contract';
import { type AgentPage, readAgent, readWhen } from '@brainoid/document';
import { readDocument } from '@brainoid/document/server';
import { and, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { Database, Queryable } from '../db/client.ts';
import {
  agentRuns,
  agents,
  linkSuggestions,
  pages,
  projectMembers,
  projects,
  users,
} from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { log } from '../log.ts';
import { loadDocument } from '../pages/content.ts';
import { indexPage } from '../pages/indexing.ts';
import { findPageByTitle, getPage, inProject } from '../pages/pages.ts';
import { requireOwner } from '../projects/projects.ts';
import {
  type AskingDependencies,
  active,
  agentBudget,
  announce,
  DOLLAR,
  finishRun,
  giveUpAbandoned,
  lockBudget,
  type Run,
  requireAgentBudget,
} from './runs.ts';

/**
 * ページで定義するエージェント。指示は欄と本文に書き、許すかどうかは所有者がここで決める。
 *
 * 守る決まりは1つ。所有者が見て承認した文章と、いまの欄と本文が1文字でも違えば、動かさない。
 * 参加者や、読ませた記事が指示を書き換えても、それが命令になることはない。
 */

export type ApprovedAgent = typeof agents.$inferSelect;

/** 種類がエージェントでないページは、何が書かれていても指示にならない。 */
export async function readAgentPage(db: Queryable, pageId: string): Promise<AgentPage | null> {
  const [page] = await db.select({ kind: pages.kind }).from(pages).where(eq(pages.id, pageId));
  if (page?.kind !== 'agent') return null;
  const { document, seq } = await loadDocument(db, pageId);
  const facts = document.facts();
  const lines = seq > 0 ? readDocument(document.encode()) : [];
  document.destroy();
  return readAgent(facts, lines);
}

export async function findAgent(db: Queryable, pageId: string): Promise<ApprovedAgent | null> {
  const [agent] = await db.select().from(agents).where(eq(agents.pageId, pageId));
  return agent ?? null;
}

/** いま動かしてよいか。よくなければ、その理由。 */
export async function agentStatus(
  db: Queryable,
  agent: ApprovedAgent | null,
  page: AgentPage | null,
): Promise<AgentStatus> {
  if (!agent) return 'new';
  if (agent.isStopped) return 'stopped';
  if (page?.text !== agent.approvedText) return 'changed';
  const [owner] = agent.approvedBy
    ? await db
        .select({ role: projectMembers.role })
        .from(projectMembers)
        .innerJoin(users, and(eq(users.id, projectMembers.userId), isNull(users.disabledAt)))
        .where(
          and(
            eq(projectMembers.projectId, agent.projectId),
            eq(projectMembers.userId, agent.approvedBy),
          ),
        )
    : [];
  return owner?.role === 'owner' ? 'active' : 'orphaned';
}

const NOT_READY: Record<Exclude<AgentStatus, 'active'>, string> = {
  new: 'は、まだ承認されていません。プロジェクトの所有者が承認すると、頼めるようになります',
  changed: 'の指示が、承認されたあとに変わりました。プロジェクトの所有者が承認し直すと、頼めます',
  orphaned: 'を承認した人が、もう所有者ではありません。いまの所有者が承認し直すと、頼めます',
  stopped: 'は、止められています。プロジェクトの所有者が承認し直すと、頼めます',
};

/** メンションで頼まれたエージェント。いま動かしてはいけないなら、その理由を例外で返す。 */
export async function findReadyAgent(
  db: Database,
  project: ProjectSummary,
  title: string,
): Promise<{ id: string; title: string }> {
  const page = await findPageByTitle(db, project, title);
  if (page?.kind !== 'agent') {
    throw new AppError('bad_request', `「${title}」は、エージェントのページではありません`);
  }
  const agent = await findAgent(db, page.id);
  const status = await agentStatus(db, agent, await readAgentPage(db, page.id));
  if (status !== 'active') {
    throw new AppError('agent_changed', `「${page.title}」${NOT_READY[status]}`);
  }
  return { id: page.id, title: page.title };
}

const LISTED = 200;

/** エージェントのページのタイトル。メンションの候補と、色を付けるかどうかに使う。 */
export async function listAgents(db: Queryable, project: ProjectSummary): Promise<string[]> {
  const rows = await db
    .select({ title: pages.title })
    .from(pages)
    .where(and(inProject(project), eq(pages.kind, 'agent')))
    .orderBy(pages.title)
    .limit(LISTED);
  return rows.map((row) => row.title);
}

const SHOWN_RUNS = 20;

export async function getAgent(
  db: Database,
  project: ProjectSummary,
  pageId: string,
): Promise<Agent> {
  await getPage(db, project, pageId);
  await giveUpAbandoned(db);
  const agent = await findAgent(db, pageId);
  const status = await agentStatus(db, agent, await readAgentPage(db, pageId));
  return {
    status,
    approvedText: agent?.approvedText ?? null,
    webSearch: agent?.webSearch ?? true,
    nextRunAt: status === 'active' ? (agent?.nextRunAt?.toISOString() ?? null) : null,
    runs: await listRuns(db, pageId),
  };
}

async function listRuns(db: Database, pageId: string): Promise<AgentRun[]> {
  const runs = await db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.agentId, pageId), isNull(agentRuns.checked)))
    .orderBy(desc(agentRuns.createdAt))
    .limit(SHOWN_RUNS);
  const written = [...new Set(runs.flatMap((run) => [run.pageId, ...run.writes]))];
  const alive = written.length
    ? await db
        .select({
          id: pages.id,
          title: pages.title,
          isProvisional: sql<boolean>`${pages.provisionalRunId} is not null`,
        })
        .from(pages)
        .where(and(inArray(pages.id, written), isNull(pages.deletedAt)))
    : [];
  const byId = new Map(alive.map((page) => [page.id, page]));
  const suggested = runs.length
    ? await db
        .selectDistinct({ runId: linkSuggestions.runId, id: pages.id, title: pages.title })
        .from(linkSuggestions)
        .innerJoin(pages, and(eq(pages.id, linkSuggestions.pageId), isNull(pages.deletedAt)))
        .where(
          and(
            eq(linkSuggestions.status, 'open'),
            inArray(
              linkSuggestions.runId,
              runs.map((run) => run.id),
            ),
          ),
        )
        .orderBy(pages.title)
    : [];
  const placeOf = ({ pageId: id, question }: Run) => {
    const page = question ? byId.get(id) : undefined;
    return page ? { id, title: page.title } : null;
  };
  return runs.map((run) => ({
    id: run.id,
    askedIn: placeOf(run),
    startedAt: run.createdAt.toISOString(),
    status: run.status,
    problem: run.problem,
    note: run.note,
    pages: run.writes.flatMap((id) => byId.get(id) ?? []),
    suggested: suggested.flatMap(({ runId, id, title }) => (runId === run.id ? { id, title } : [])),
    isUndone: run.undoneAt !== null,
  }));
}

// ---- 所有者が決めること ----

export const requireAi = ({ enqueue }: AskingDependencies, project: ProjectSummary) => {
  if (!enqueue || !project.ai) {
    throw new AppError('ai_unavailable', 'このプロジェクトでは、AIを使わない設定になっています');
  }
  return enqueue;
};

/** 所有者が見た文章を、そのまま動かしてよいと認める。 */
export async function approveAgent(
  deps: AskingDependencies,
  project: ProjectSummary,
  userId: string,
  pageId: string,
  input: { text: string; webSearch: boolean; timeZone: string },
): Promise<void> {
  requireOwner(project);
  requireAi(deps, project);
  await getPage(deps.db, project, pageId);
  // 本文に「いつ:: 」と書いていたころのページなら、先に欄へ移す。
  await indexPage(deps.db, pageId);
  const page = await readAgentPage(deps.db, pageId);
  if (page?.text !== input.text) {
    throw new AppError(
      'agent_changed',
      '確かめている間に、指示が変わりました。もう一度読んでから、承認してください',
    );
  }
  const values = {
    projectId: project.id,
    approvedBy: userId,
    approvedAt: new Date(),
    approvedText: page.text,
    webSearch: input.webSearch,
    timeZone: input.timeZone,
    isStopped: false,
    nextRunAt: planNext(page.when, input.timeZone, new Date()),
  };
  await deps.db
    .insert(agents)
    .values({ pageId, ...values })
    .onConflictDoUpdate({ target: agents.pageId, set: values });
  await announce(deps.db, { pageId, agentId: pageId });
}

/** 「いつ」の欄が空なら、手で動かしたときだけ働く。 */
function planNext(when: string | null, timeZone: string, after: Date): Date | null {
  if (when === null) return null;
  const schedule = parseSchedule(when);
  if (!schedule) {
    throw new AppError(
      'bad_request',
      `「いつ」の「${when}」を読み取れません。${SCHEDULE_EXAMPLES}のように書いてください`,
    );
  }
  return nextRunAt(schedule, after, timeZone);
}

/** 止める。いま働いていれば、それも止める。 */
export async function stopAgent(
  db: Database,
  project: ProjectSummary,
  pageId: string,
): Promise<void> {
  requireOwner(project);
  await getPage(db, project, pageId);
  await haltAgent(db, pageId);
}

/** もう一度承認されるまで、動かさない。 */
export async function haltAgent(db: Queryable, pageId: string): Promise<void> {
  await db
    .update(agents)
    .set({ isStopped: true, nextRunAt: null })
    .where(eq(agents.pageId, pageId));
  await db
    .update(agentRuns)
    .set({ stopRequested: true })
    .where(and(eq(agentRuns.agentId, pageId), active));
  await announce(db, { pageId, agentId: pageId });
}

/** 予定を待たずに、いま1回働かせる。 */
export async function runAgentNow(
  deps: AskingDependencies,
  project: ProjectSummary,
  userId: string,
  pageId: string,
): Promise<void> {
  requireOwner(project);
  const enqueue = requireAi(deps, project);
  await getPage(deps.db, project, pageId);
  const agent = await findAgent(deps.db, pageId);
  const status = await agentStatus(deps.db, agent, await readAgentPage(deps.db, pageId));
  if (!agent || status !== 'active') {
    throw new AppError('agent_changed', 'いまの指示は、まだ承認されていません');
  }
  const run = await deps.db.transaction(async (tx) => {
    await lockBudget(tx);
    await giveUpAbandoned(tx);
    await requireAgentBudget(tx, deps.env, project.id);
    return startRun(tx, agent, userId, deps.env.AI_AGENT_RUN_USD * DOLLAR);
  });
  if (!run) return;
  try {
    await enqueue(run);
  } catch (err) {
    log.error({ err, runId: run.id }, 'エージェントの仕事を渡せませんでした');
    await finishRun(deps.db, run, { status: 'failed', problem: 'unavailable', cost: 0 });
    throw new AppError(
      'ai_unavailable',
      'AIにつながりません。少し待ってから、もう一度試してください',
    );
  }
  await announce(deps.db, run);
}

/** 朝の同じ時刻に予定が重なると、列で待つ。これだけたっても始まらなければ、あきらめる。 */
const QUEUE_WAIT = '3 hours';

/** 働いた記録を作る。もう働いていればnull。予定の仕事と「今すぐ実行」が、同時に2つ動くことはない。 */
async function startRun(
  tx: Queryable,
  agent: ApprovedAgent,
  userId: string,
  cost: number,
): Promise<Run | null> {
  const [run] = await tx
    .insert(agentRuns)
    .values({
      projectId: agent.projectId,
      pageId: agent.pageId,
      agentId: agent.pageId,
      userId,
      question: '',
      cost,
      leaseUntil: sql`now() + ${QUEUE_WAIT}::interval`,
    })
    .onConflictDoNothing()
    .returning();
  return run ?? null;
}

// ---- 時刻の来たものを動かす ----

const HOUR = 3_600_000;
const DUE_MAX = 1_000;
/** 記録を作ったのに、これだけたっても始まっていない仕事は、渡し損ねたとみなして渡し直す。 */
const UNSENT = sql`now() - interval '1 minute'`;

/**
 * 1分ごとに呼ばれる。時刻の来たエージェントを1回ずつ働かせ、次の時刻に進める。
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

    const [place] = await tx
      .select({ id: pages.id })
      .from(pages)
      .innerJoin(projects, and(eq(projects.id, pages.projectId), isNull(projects.deletedAt)))
      .where(and(eq(pages.id, pageId), isNull(pages.deletedAt), eq(projects.aiEnabled, true)));
    const status = place && (await agentStatus(tx, agent, await readAgentPage(tx, pageId)));
    if (status !== 'active' || !agent.approvedBy) {
      await moveOn();
      return null;
    }

    await lockBudget(tx);
    const budget = await agentBudget(tx, env, agent.projectId);
    // 番を進めずに、次の回にもう一度確かめる。
    if (budget === 'wait') return null;
    await moveOn();
    if (budget === 'spent') {
      // 黙って休まず、なぜ働かなかったかを残す。
      const run = await startRun(tx, agent, agent.approvedBy, 0);
      if (run) await finishRun(tx, run, { status: 'failed', problem: 'limit', cost: 0 });
      return null;
    }
    return startRun(tx, agent, agent.approvedBy, env.AI_AGENT_RUN_USD * DOLLAR);
  });
}
