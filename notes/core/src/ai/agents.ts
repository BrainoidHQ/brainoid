import { isDeepStrictEqual } from 'node:util';
import { cancel, hasBalance, policyOf, toYen, users } from '@brainoid/account-core';
import {
  type Agent,
  type AgentRun,
  type AgentStatus,
  type NoteChange,
  nextRunAt,
  noteKey,
  type ProjectSummary,
  parseSchedule,
  parseTrigger,
  SCHEDULE_EXAMPLES,
} from '@brainoid/notes-contract';
import { type AgentNote, readAgent } from '@brainoid/notes-document';
import { readDocument } from '@brainoid/notes-document/server';
import type { Database, Queryable } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { AskingEnv } from '../env.ts';
import { forgetArrivals, triggerOf } from '../notes/arrivals.ts';
import { loadDocument } from '../notes/content.ts';
import { indexNote } from '../notes/indexing.ts';
import { findNoteByTitle, getNote, inProject } from '../notes/notes.ts';
import { withAccess } from '../projects/access.ts';
import { requireOwner } from '../projects/projects.ts';
import { agentRuns, agents, linkSuggestions, notes, projectMembers } from '../schema.ts';
import { countWaiting } from './arrivals.ts';
import {
  type AskingDependencies,
  active,
  announce,
  DOLLAR,
  giveUpAbandoned,
  handOver,
  isNoteRun,
  lockBudget,
  type NoteRun,
  type Reserved,
  type Run,
  requireBudget,
} from './runs.ts';
import { jobOf } from './spending.ts';

/**
 * ノートで定義するエージェント。指示は欄と本文に書き、許すかどうかは所有者がここで決める。
 *
 * 守る決まりは1つ。所有者が見て承認した文章と、いまの欄と本文が1文字でも違えば、動かさない。
 * 参加者や、読ませた記事が指示を書き換えても、それが命令になることはない。
 */

export type ApprovedAgent = typeof agents.$inferSelect;

/** 種類がエージェントでないノートは、何が書かれていても指示にならない。 */
export async function readAgentNote(db: Queryable, noteId: string): Promise<AgentNote | null> {
  const [note] = await db.select({ kind: notes.kind }).from(notes).where(eq(notes.id, noteId));
  if (note?.kind !== 'agent') return null;
  const { document, seq } = await loadDocument(db, noteId);
  const facts = document.facts();
  const lines = seq > 0 ? readDocument(document.encode()) : [];
  document.destroy();
  return readAgent(facts, lines);
}

export async function findAgent(db: Queryable, noteId: string): Promise<ApprovedAgent | null> {
  const [agent] = await db.select().from(agents).where(eq(agents.noteId, noteId));
  return agent ?? null;
}

/** いま動かしてよいか。よくなければ、その理由。 */
export async function agentStatus(
  db: Queryable,
  agent: ApprovedAgent | null,
  note: AgentNote | null,
): Promise<AgentStatus> {
  if (!agent) return 'new';
  if (agent.isStopped) return 'stopped';
  if (note?.text !== agent.approvedText) return 'changed';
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
  new: 'は、まだ承認されていません。プロジェクトの所有者が承認すると、依頼できるようになります',
  changed: 'の指示が、承認後に変更されました。プロジェクトの所有者が再度承認すると、依頼できます',
  orphaned: 'を承認した人は、現在所有者ではありません。現在の所有者が再度承認すると、依頼できます',
  stopped: 'は停止されています。プロジェクトの所有者が再度承認すると、依頼できます',
};

/** メンションで頼まれたエージェント。いま動かしてはいけないなら、その理由を例外で返す。 */
export async function findReadyAgent(
  db: Database,
  project: ProjectSummary,
  title: string,
): Promise<{ id: string; title: string; approvedBy: string }> {
  const note = await findNoteByTitle(db, project, title);
  if (note?.kind !== 'agent') {
    throw new AppError('bad_request', `「${title}」は、エージェントのノートではありません`);
  }
  const agent = await findAgent(db, note.id);
  const status = await agentStatus(db, agent, await readAgentNote(db, note.id));
  if (status !== 'active' || !agent?.approvedBy) {
    const reason = NOT_READY[status === 'active' ? 'orphaned' : status];
    throw new AppError('agent_changed', `「${note.title}」${reason}`);
  }
  return { id: note.id, title: note.title, approvedBy: agent.approvedBy };
}

const LISTED = 200;

/** エージェントのノートのタイトル。メンションの候補と、色を付けるかどうかに使う。 */
export async function listAgents(db: Queryable, project: ProjectSummary): Promise<string[]> {
  const rows = await db
    .select({ title: notes.title })
    .from(notes)
    .where(and(inProject(project), eq(notes.kind, 'agent')))
    .orderBy(notes.title)
    .limit(LISTED);
  return rows.map((row) => row.title);
}

const SHOWN_RUNS = 20;

export async function getAgent(
  db: Database,
  env: AskingEnv,
  project: ProjectSummary,
  noteId: string,
): Promise<Agent> {
  await getNote(db, project, noteId);
  await giveUpAbandoned(db);
  const agent = await findAgent(db, noteId);
  const status = await agentStatus(db, agent, await readAgentNote(db, noteId));
  return {
    status,
    approvedText: agent?.approvedText ?? null,
    webSearch: agent?.webSearch ?? true,
    fillsProperties: agent?.fillsProperties ?? null,
    nextRunAt: status === 'active' ? (agent?.nextRunAt?.toISOString() ?? null) : null,
    waiting: await countWaiting(db, noteId, agent && triggerOf(agent)),
    averageYen: await averageYen(db, env, noteId),
    runs: await listRuns(db, noteId),
  };
}

/** 最近の、終わりまで働いた回の平均。承認する人に、月にいくらかかりそうかを見せる。 */
async function averageYen(db: Database, env: AskingEnv, noteId: string): Promise<number | null> {
  const policy = policyOf(env);
  if (!hasBalance(policy)) return null;
  const recent = await db
    .select({ cost: agentRuns.cost })
    .from(agentRuns)
    .where(
      and(eq(agentRuns.agentId, noteId), isNull(agentRuns.checked), eq(agentRuns.status, 'done')),
    )
    .orderBy(desc(agentRuns.createdAt))
    .limit(SHOWN_RUNS);
  if (!recent.length) return null;
  const total = recent.reduce((sum, { cost }) => sum + cost, 0);
  return toYen(policy, total / recent.length);
}

async function listRuns(db: Database, noteId: string): Promise<AgentRun[]> {
  const found = await db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.agentId, noteId), isNull(agentRuns.checked)))
    .orderBy(desc(agentRuns.createdAt))
    .limit(SHOWN_RUNS);
  const runs = found.filter(isNoteRun);
  const written = [...new Set(runs.flatMap((run) => [run.noteId, ...run.writes]))];
  const alive = written.length
    ? await db
        .select({
          id: notes.id,
          title: notes.title,
          isProvisional: notes.isProvisional,
        })
        .from(notes)
        .where(and(inArray(notes.id, written), isNull(notes.deletedAt)))
    : [];
  const byId = new Map(alive.map((note) => [note.id, note]));
  const suggested = runs.length
    ? await db
        .selectDistinct({ runId: linkSuggestions.runId, id: notes.id, title: notes.title })
        .from(linkSuggestions)
        .innerJoin(notes, and(eq(notes.id, linkSuggestions.noteId), isNull(notes.deletedAt)))
        .where(
          and(
            eq(linkSuggestions.status, 'open'),
            inArray(
              linkSuggestions.runId,
              runs.map((run) => run.id),
            ),
          ),
        )
        .orderBy(notes.title)
    : [];
  const placeOf = ({ noteId: id }: NoteRun) => {
    const note = byId.get(id);
    return note ? { id, title: note.title } : null;
  };
  return runs.map((run) => ({
    id: run.id,
    askedIn: run.question ? placeOf(run) : null,
    triggeredBy: isTriggered(run) ? placeOf(run) : null,
    change: run.change,
    startedAt: run.createdAt.toISOString(),
    status: run.status,
    problem: run.problem,
    summary: run.summary,
    notes: run.writes.flatMap((id) => byId.get(id) ?? []),
    filled: run.fills.map(({ name }) => name),
    suggested: suggested.flatMap(({ runId, id, title }) => (runId === run.id ? { id, title } : [])),
    isUndone: run.undoneAt !== null,
  }));
}

/** 頼まれたのでも、時刻が来たのでもなく、ノートに起きたことで働いた記録か。 */
export const isTriggered = ({ question, noteId, agentId }: Run) =>
  question === '' && agentId !== null && noteId !== agentId;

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
  noteId: string,
  input: { text: string; webSearch: boolean; fillsProperties: boolean; timeZone: string },
): Promise<void> {
  requireOwner(project);
  requireAi(deps, project);
  await getNote(deps.db, project, noteId);
  // 本文に「いつ:: 」と書いていたころのノートなら、先に欄へ移す。
  await indexNote(deps.db, noteId);
  const note = await readAgentNote(deps.db, noteId);
  if (note?.text !== input.text) {
    throw new AppError(
      'agent_changed',
      '確認している間に指示が変更されました。もう一度読んでから承認してください',
    );
  }
  const trigger = note.when === null ? null : parseTrigger(note.when);
  const typeKey = trigger && noteKey(trigger.type);
  const values = {
    projectId: project.id,
    approvedBy: userId,
    approvedAt: new Date(),
    approvedText: note.text,
    webSearch: input.webSearch,
    fillsProperties: input.fillsProperties,
    addedTypeKey: trigger?.event === 'added' ? typeKey : null,
    watchedTypeKey: trigger?.event === 'added' ? null : typeKey,
    timeZone: input.timeZone,
    isStopped: false,
    nextRunAt: planNext(note.when, input.timeZone, new Date()),
  };
  await withAccess(deps.db, project, userId, async (tx, current) => {
    requireOwner(current);
    const before = await findAgent(tx, noteId);
    // 待つことが変わったら、前の決まりで並んだノートでは働かせない。
    if (before && !isDeepStrictEqual(triggerOf(before), trigger)) await forgetArrivals(tx, noteId);
    await tx
      .insert(agents)
      .values({ noteId, ...values })
      .onConflictDoUpdate({ target: agents.noteId, set: values });
  });
  await announce(deps.db, { noteId, agentId: noteId });
}

/** 次に働く時刻。「いつ」の欄が空か、ノートに起きることを待つなら、時刻では働かない。 */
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
  userId: string,
  noteId: string,
): Promise<void> {
  await withAccess(db, project, userId, async (tx, current) => {
    requireOwner(current);
    await getNote(tx, project, noteId);
    await haltAgent(tx, noteId);
  });
}

/** もう一度承認されるまで、動かさない。 */
export async function haltAgent(db: Queryable, noteId: string): Promise<void> {
  await db
    .update(agents)
    .set({ isStopped: true, nextRunAt: null })
    .where(eq(agents.noteId, noteId));
  await forgetArrivals(db, noteId);
  await db
    .update(agentRuns)
    .set({ stopRequested: true })
    .where(and(eq(agentRuns.agentId, noteId), active));
  await announce(db, { noteId, agentId: noteId });
}

/** 予定を待たずに、いま1回働かせる。費用は、承認した人ではなく、押した人から引く。 */
export async function runAgentNow(
  deps: AskingDependencies,
  project: ProjectSummary,
  userId: string,
  noteId: string,
): Promise<void> {
  requireOwner(project);
  const enqueue = requireAi(deps, project);
  await getNote(deps.db, project, noteId);
  const agent = await findAgent(deps.db, noteId);
  const status = await agentStatus(deps.db, agent, await readAgentNote(deps.db, noteId));
  if (!agent?.approvedBy || status !== 'active') {
    throw new AppError('agent_changed', '現在の指示は、まだ承認されていません');
  }
  const run = await withAccess(deps.db, project, userId, async (tx, current) => {
    requireOwner(current);
    await lockBudget(tx);
    await giveUpAbandoned(tx);
    const reserved = await requireBudget(
      tx,
      deps.env,
      userId,
      'mention',
      deps.env.AI_AGENT_RUN_USD * DOLLAR,
    );
    return startRun(tx, agent, userId, reserved);
  });
  if (!run) return;
  await handOver(deps.db, enqueue, run);
  await announce(deps.db, run);
}

/** 朝の同じ時刻に予定が重なると、列で待つ。これだけたっても始まらなければ、あきらめる。 */
const QUEUE_WAIT = '3 hours';

/**
 * 働いた記録を作る。同じノートで、もう働いていればnull。
 * 予定の仕事と「今すぐ実行」が同時に2つ動くことも、2つのエージェントが同時に同じ欄を埋めることもない。
 * 作らなければ、取り置いた費用は戻す。
 */
export async function startRun(
  tx: Queryable,
  agent: ApprovedAgent,
  userId: string,
  reserved: Omit<Reserved, 'id'> & Partial<Pick<Reserved, 'id'>>,
  /** ノートに起きたことで働くなら、そのノート。 */
  about: { noteId: string; change: NoteChange | null } = { noteId: agent.noteId, change: null },
): Promise<Run | null> {
  const [run] = await tx
    .insert(agentRuns)
    .values({
      ...reserved,
      projectId: agent.projectId,
      ...about,
      agentId: agent.noteId,
      approvedBy: agent.approvedBy,
      userId,
      question: '',
      leaseUntil: sql`now() + ${QUEUE_WAIT}::interval`,
    })
    .onConflictDoNothing()
    .returning();
  if (!run && reserved.id) await cancel(tx, jobOf(reserved.id));
  return run ?? null;
}
