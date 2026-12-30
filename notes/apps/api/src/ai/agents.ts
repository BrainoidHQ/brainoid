import { isDeepStrictEqual } from 'node:util';
import {
  type Agent,
  type AgentRun,
  type AgentStatus,
  nextRunAt,
  type PageChange,
  type ProjectSummary,
  pageKey,
  parseSchedule,
  parseTrigger,
  SCHEDULE_EXAMPLES,
} from '@brainoid/contract';
import { type AgentPage, readAgent } from '@brainoid/document';
import { readDocument } from '@brainoid/document/server';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Database, Queryable } from '../db/client.ts';
import { agentRuns, agents, linkSuggestions, pages, projectMembers, users } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { forgetArrivals, triggerOf } from '../pages/arrivals.ts';
import { loadDocument } from '../pages/content.ts';
import { indexPage } from '../pages/indexing.ts';
import { findPageByTitle, getPage, inProject } from '../pages/pages.ts';
import { requireOwner } from '../projects/projects.ts';
import { countWaiting } from './arrivals.ts';
import {
  type AskingDependencies,
  active,
  announce,
  DOLLAR,
  giveUpAbandoned,
  handOver,
  isPageRun,
  lockBudget,
  type PageRun,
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
): Promise<{ id: string; title: string; approvedBy: string }> {
  const page = await findPageByTitle(db, project, title);
  if (page?.kind !== 'agent') {
    throw new AppError('bad_request', `「${title}」は、エージェントのページではありません`);
  }
  const agent = await findAgent(db, page.id);
  const status = await agentStatus(db, agent, await readAgentPage(db, page.id));
  if (status !== 'active' || !agent?.approvedBy) {
    const reason = NOT_READY[status === 'active' ? 'orphaned' : status];
    throw new AppError('agent_changed', `「${page.title}」${reason}`);
  }
  return { id: page.id, title: page.title, approvedBy: agent.approvedBy };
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
    fillsProperties: agent?.fillsProperties ?? null,
    nextRunAt: status === 'active' ? (agent?.nextRunAt?.toISOString() ?? null) : null,
    waiting: await countWaiting(db, pageId, agent && triggerOf(agent)),
    runs: await listRuns(db, pageId),
  };
}

async function listRuns(db: Database, pageId: string): Promise<AgentRun[]> {
  const found = await db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.agentId, pageId), isNull(agentRuns.checked)))
    .orderBy(desc(agentRuns.createdAt))
    .limit(SHOWN_RUNS);
  const runs = found.filter(isPageRun);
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
  const placeOf = ({ pageId: id }: PageRun) => {
    const page = byId.get(id);
    return page ? { id, title: page.title } : null;
  };
  return runs.map((run) => ({
    id: run.id,
    askedIn: run.question ? placeOf(run) : null,
    triggeredBy: isTriggered(run) ? placeOf(run) : null,
    change: run.change,
    startedAt: run.createdAt.toISOString(),
    status: run.status,
    problem: run.problem,
    note: run.note,
    pages: run.writes.flatMap((id) => byId.get(id) ?? []),
    filled: run.fills.map(({ name }) => name),
    suggested: suggested.flatMap(({ runId, id, title }) => (runId === run.id ? { id, title } : [])),
    isUndone: run.undoneAt !== null,
  }));
}

/** 頼まれたのでも、時刻が来たのでもなく、ページに起きたことで働いた記録か。 */
export const isTriggered = ({ question, pageId, agentId }: Run) =>
  question === '' && agentId !== null && pageId !== agentId;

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
  input: { text: string; webSearch: boolean; fillsProperties: boolean; timeZone: string },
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
  const trigger = page.when === null ? null : parseTrigger(page.when);
  const typeKey = trigger && pageKey(trigger.type);
  const values = {
    projectId: project.id,
    approvedBy: userId,
    approvedAt: new Date(),
    approvedText: page.text,
    webSearch: input.webSearch,
    fillsProperties: input.fillsProperties,
    addedTypeKey: trigger?.event === 'added' ? typeKey : null,
    watchedTypeKey: trigger?.event === 'added' ? null : typeKey,
    timeZone: input.timeZone,
    isStopped: false,
    nextRunAt: planNext(page.when, input.timeZone, new Date()),
  };
  await deps.db.transaction(async (tx) => {
    const before = await findAgent(tx, pageId);
    // 待つことが変わったら、前の決まりで並んだページでは働かせない。
    if (before && !isDeepStrictEqual(triggerOf(before), trigger)) await forgetArrivals(tx, pageId);
    await tx
      .insert(agents)
      .values({ pageId, ...values })
      .onConflictDoUpdate({ target: agents.pageId, set: values });
  });
  await announce(deps.db, { pageId, agentId: pageId });
}

/** 次に働く時刻。「いつ」の欄が空か、ページに起きることを待つなら、時刻では働かない。 */
export function planNext(when: string | null, timeZone: string, after: Date): Date | null {
  if (when === null || parseTrigger(when) !== null) return null;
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
  await forgetArrivals(db, pageId);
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
  if (!agent?.approvedBy || status !== 'active') {
    throw new AppError('agent_changed', 'いまの指示は、まだ承認されていません');
  }
  const { approvedBy } = agent;
  const run = await deps.db.transaction(async (tx) => {
    await lockBudget(tx);
    await giveUpAbandoned(tx);
    await requireAgentBudget(tx, deps.env, approvedBy, userId);
    return startRun(tx, agent, userId, deps.env.AI_AGENT_RUN_USD * DOLLAR);
  });
  if (!run) return;
  await handOver(deps.db, enqueue, run);
  await announce(deps.db, run);
}

/** 朝の同じ時刻に予定が重なると、列で待つ。これだけたっても始まらなければ、あきらめる。 */
const QUEUE_WAIT = '3 hours';

/**
 * 働いた記録を作る。同じページで、もう働いていればnull。
 * 予定の仕事と「今すぐ実行」が同時に2つ動くことも、2つのエージェントが同時に同じ欄を埋めることもない。
 */
export async function startRun(
  tx: Queryable,
  agent: ApprovedAgent,
  userId: string,
  cost: number,
  /** ページに起きたことで働くなら、そのページ。 */
  about: { pageId: string; change: PageChange | null } = { pageId: agent.pageId, change: null },
): Promise<Run | null> {
  const [run] = await tx
    .insert(agentRuns)
    .values({
      projectId: agent.projectId,
      ...about,
      agentId: agent.pageId,
      userId,
      payerId: agent.approvedBy,
      question: '',
      cost,
      leaseUntil: sql`now() + ${QUEUE_WAIT}::interval`,
    })
    .onConflictDoNothing()
    .returning();
  return run ?? null;
}
