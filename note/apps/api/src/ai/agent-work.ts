import type { PageKind, ProjectSummary, ReplyProblem } from '@brainoid/contract';
import { type AskedDocument, readDocument } from '@brainoid/document/server';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { agentRuns, linkSuggestions, pages } from '../db/schema.ts';
import { log } from '../log.ts';
import { loadDocument } from '../pages/content.ts';
import { AGENT_TOOLS, AgentHands } from './agent-tools.ts';
import { agentStatus, findAgent, readAgentPage } from './agents.ts';
import { contextLimit, gatherContext } from './context.ts';
import { type Model, ModelError } from './model.ts';
import { AGENT_REPLY_SYSTEM, AGENT_SYSTEM, buildAgentPrompt } from './prompt.ts';
import { type Run, type RunResult, recordReads, renewRun, TooLong } from './runs.ts';
import { Talk } from './talk.ts';
import type { Place } from './work.ts';

export const AGENT_TIME_LIMIT_MS = 8 * 60_000;
const CHECK_INTERVAL_MS = 1_000;
const TURNS_MAX = 24;
/** 1回のやり取りで、続けてWebを検索してよい数。 */
const SEARCHES_PER_TURN = 3;
const NOTE_MAX = 300;
/** 同じニュースを毎日書かないように、前に書いたものを見せる。 */
const REMEMBERED_PAGES = 40;

interface AgentTask {
  db: Database;
  model: Model;
  run: Run;
  project: ProjectSummary;
  /** エージェントのページ。 */
  page: { id: string; title: string; kind: PageKind };
  /** メンションで頼まれたなら、そのページと行。 */
  request: { page: { id: string; title: string; kind: PageKind }; asked: AskedDocument } | null;
  signal: AbortSignal;
  /** 読んだページを記録に残す。 */
  remember(pageIds: readonly string[]): Promise<void>;
}

export interface AgentWork {
  talk: Talk;
  /** 最後に書いた文章。予定の仕事では報告に、頼まれた仕事では返事になる。 */
  report(): string;
}

/**
 * エージェントの1回分の仕事を支度する。いま動かしてはいけなければnull。
 * 予定の仕事でも、頼まれた仕事でも、指示、道具、守ることは同じ。頼みの行は、承認された指示に加わるだけ。
 */
export async function prepareAgent(task: AgentTask): Promise<AgentWork | null> {
  const { db, model, run, project, page, request, signal, remember } = task;
  // 頼まれてから始まるまでの間にも、指示や権限は変わりうる。始める直前に、もう一度確かめる。
  const agent = await findAgent(db, page.id);
  if (!agent || (await agentStatus(db, agent, await readAgentPage(db, page.id))) !== 'active') {
    return null;
  }
  const { document, seq } = await loadDocument(db, page.id);
  const facts = document.facts();
  const lines = seq > 0 ? readDocument(document.encode()) : [];
  document.destroy();
  const own = { facts, lines, question: -1, agent: null, reply: -1 };
  const limit = contextLimit(run.cost, model) / (request ? 2 : 1);
  const context = await gatherContext(db, project, page, own, limit);
  const asked = request && (await gatherContext(db, project, request.page, request.asked, limit));
  const known = new Set([page.id, request?.page.id]);
  const sources = [...context.sources, ...(asked?.sources ?? [])].filter(({ id }) => {
    const isNew = !known.has(id);
    known.add(id);
    return isNew;
  });
  await remember(sources.map((source) => source.id));

  const hands = new AgentHands(db, project, run);
  hands.learnFrom(agent.approvedText);
  if (asked) hands.learnFrom(asked.own);
  for (const source of sources) hands.learnFrom(source.text);

  let report = '';
  const talk = new Talk({
    model,
    system: request ? AGENT_REPLY_SYSTEM : AGENT_SYSTEM,
    prompt: buildAgentPrompt({
      name: page.title,
      instructions: agent.approvedText,
      sources,
      written: await listWritten(db, page.id),
      request: asked,
      today: new Date(),
      timeZone: agent.timeZone,
    }),
    tools: AGENT_TOOLS,
    ...(agent.webSearch
      ? { webSearch: { maxUses: SEARCHES_PER_TURN, timeZone: agent.timeZone } }
      : {}),
    limit: run.cost,
    turnsMax: TURNS_MAX,
    signal,
    // 最後に書いた文章だけが残る。道具を使う前の独り言は、そのつど捨てる。
    onText: (text) => {
      report += text;
    },
    onFound: (urls) => {
      report = '';
      hands.learnUrls(urls);
    },
    runTool: async (call) => {
      report = '';
      const { text, read } = await hands.use(call);
      if (read && read !== request?.page.id) await remember([read]);
      return text;
    },
  });
  return { talk, report: () => (request ? hands.tidyReply(report) : report) };
}

/** 予定の時刻が来たか、「今すぐ実行」を押されたエージェントを、1回働かせる。書いたものは、すべて仮のページか、提案になる。 */
export async function workAsAgent(
  db: Database,
  model: Model,
  run: Run,
  { project, page }: Place,
): Promise<RunResult> {
  // 前の回が、途中で落ちている。やり直すと、同じことを2回書いてしまう。
  if (await hasWritten(db, run)) return { status: 'failed', problem: 'interrupted' };
  const abort = new AbortController();
  const reads = new Set<string>();
  const work = await prepareAgent({
    db,
    model,
    run,
    project,
    page,
    request: null,
    signal: abort.signal,
    remember: async (pageIds) => {
      const before = reads.size;
      for (const id of pageIds) reads.add(id);
      if (reads.size > before) await recordReads(db, run, [...reads]);
    },
  });
  if (!work) return { status: 'stopped', cost: 0 };

  let isStopped = false;
  const checking = setInterval(() => {
    renewRun(db, run.id)
      .then(({ stopRequested }) => {
        if (!stopRequested) return;
        isStopped = true;
        abort.abort();
      })
      .catch((err: unknown) => log.warn({ err, runId: run.id }, '生きていると知らせられません'));
  }, CHECK_INTERVAL_MS);
  const timeout = setTimeout(() => abort.abort(new TooLong()), AGENT_TIME_LIMIT_MS);
  let problem: ReplyProblem | null = null;
  try {
    problem = await work.talk.run();
  } catch (error) {
    if (error instanceof ModelError) {
      problem = error.problem;
      const level = problem === 'busy' ? 'warn' : 'error';
      log[level]({ err: error, runId: run.id }, 'AIを呼び出せませんでした');
    } else if (abort.signal.reason instanceof TooLong) problem = 'too_long';
    else if (!isStopped) throw error;
  } finally {
    clearInterval(checking);
    clearTimeout(timeout);
  }
  return {
    status: isStopped ? 'stopped' : problem ? 'failed' : 'done',
    problem: isStopped ? null : problem,
    note: noteOf(work.report()),
    usage: work.talk.total(),
    cost: work.talk.cost(),
  };
}

/** エージェントのページの「実行履歴」に出す一言。 */
export const noteOf = (report: string) =>
  [...report.replace(/\s+/g, ' ').trim()].slice(0, NOTE_MAX).join('');

/** 途中で落ちた回が、もう何かを書いていたか。 */
export async function hasWritten(db: Database, run: Run): Promise<boolean> {
  if (run.writes.length) return true;
  const [suggested] = await db
    .select({ id: linkSuggestions.id })
    .from(linkSuggestions)
    .where(eq(linkSuggestions.runId, run.id))
    .limit(1);
  return suggested !== undefined;
}

/** このエージェントが、前の回までに作ったページのタイトル。消されたものも、また書かないように含める。 */
async function listWritten(db: Database, agentPageId: string): Promise<string[]> {
  const written = db
    .select({ id: sql<string>`unnest(${agentRuns.writes})` })
    .from(agentRuns)
    .where(eq(agentRuns.agentId, agentPageId));
  const rows = await db
    .select({ title: pages.title })
    .from(pages)
    .where(inArray(pages.id, written))
    .orderBy(desc(pages.createdAt))
    .limit(REMEMBERED_PAGES);
  return rows.map((row) => row.title);
}
