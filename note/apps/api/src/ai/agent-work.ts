import type { PageChange, PageKind, ProjectSummary, ReplyProblem } from '@brainoid/contract';
import { parseMarkdown, referencesOf } from '@brainoid/document';
import { type AskedDocument, readDocument } from '@brainoid/document/server';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { agentRuns, linkSuggestions, pages } from '../db/schema.ts';
import { log } from '../log.ts';
import { loadDocument } from '../pages/content.ts';
import { listEmptyProperties } from '../pages/filling.ts';
import { getPage } from '../pages/pages.ts';
import { isPublished } from '../pages/publishing.ts';
import { AgentReply } from './agent-reply.ts';
import { AgentHands, agentTools, type FillTask } from './agent-tools.ts';
import { agentStatus, findAgent, isTriggered, readAgentPage } from './agents.ts';
import { contextLimit, gatherContext } from './context.ts';
import { type Model, ModelError } from './model.ts';
import type { FindPicture } from './pictures.ts';
import { AGENT_REPLY_SYSTEM, AGENT_SYSTEM, buildAgentPrompt } from './prompt.ts';
import { type Run, type RunResult, recordReads, renewRun, TooLong } from './runs.ts';
import { Talk } from './talk.ts';
import { SeenUrls, webFor } from './web.ts';
import type { Place } from './work.ts';

export const AGENT_TIME_LIMIT_MS = 8 * 60_000;
const CHECK_INTERVAL_MS = 1_000;
const TURNS_MAX = 24;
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
  /** 働くきっかけになったページ。メンションで頼まれたか、追加されたか、変わったか。予定の仕事ならnull。 */
  about: {
    reason: 'asked' | 'added' | PageChange;
    page: { id: string; title: string; kind: PageKind };
    asked: AskedDocument;
  } | null;
  findPicture: FindPicture;
  signal: AbortSignal;
  urls: SeenUrls;
  /** 読んだページを記録に残す。 */
  remember(pageIds: readonly string[]): Promise<void>;
  /** メンションで頼まれた仕事の返事。本文に書いてよいと確かめた行から順に届く。 */
  onReply?(text: string): void;
}

export interface AgentWork {
  talk: Talk;
  /** 最後まで働く。終わりまで届かなかったら、その理由を返す。 */
  run(): Promise<ReplyProblem | null>;
  /** 最後に書いた文章。どこにも見せずに働いた仕事の、報告になる。 */
  report(): string;
}

/**
 * エージェントの1回分の仕事を支度する。いま動かしてはいけなければnull。
 * どのきっかけでも、指示と、守ることは同じ。頼みの行は、承認された指示に加わるだけ。
 * 空のプロパティを埋められるのは、きっかけになったページだけ。
 */
export async function prepareAgent(task: AgentTask): Promise<AgentWork | null> {
  const { db, model, run, project, page, about, signal, urls, remember } = task;
  // 頼まれてから始まるまでの間にも、指示や権限は変わりうる。始める直前に、もう一度確かめる。
  const agent = await findAgent(db, page.id);
  if (!agent || (await agentStatus(db, agent, await readAgentPage(db, page.id))) !== 'active') {
    return null;
  }
  const own = await readWhole(db, page.id);
  const limit = contextLimit(run.cost, model) / (about ? 2 : 1);
  const context = await gatherContext(db, project, page, own, limit);
  const asked = about && (await gatherContext(db, project, about.page, about.asked, limit));
  const known = new Set([page.id, about?.page.id]);
  const sources = [...context.sources, ...(asked?.sources ?? [])].filter(({ id }) => {
    const isNew = !known.has(id);
    known.add(id);
    return isNew;
  });
  await remember(sources.map((source) => source.id));

  const isAsked = about?.reason === 'asked';
  const canFill = agent.fillsProperties && about?.page.kind === 'page';
  const isPublic = canFill && !isAsked && (await isPublished(db, about.page.id));
  const fillable =
    canFill && !isPublic ? await listEmptyProperties(db, project, about.page.id) : [];
  const fill: FillTask | null =
    canFill && fillable.length
      ? { pageId: about.page.id, isAsked, findPicture: agent.webSearch ? task.findPicture : null }
      : null;
  const hands = new AgentHands(db, project, run, urls, fill, signal);
  urls.learnNoted(referencesOf(parseMarkdown(agent.approvedText)).links);
  if (asked) urls.learnNoted(asked.urls);
  for (const source of sources) urls.learnNoted(source.urls);

  let report = '';
  const reply = new AgentReply(
    (markdown) => hands.tidyReply(markdown),
    (text) => task.onReply?.(text),
  );
  // 最後に書いた文章だけを残す。道具を使う前の独り言は、出典も一緒に、そのつど捨てる。
  const restart = () => {
    report = '';
    reply.restart();
    if (!reply.hasWritten) urls.forgetCited();
  };
  const talk = new Talk({
    model,
    system: isAsked ? AGENT_REPLY_SYSTEM : AGENT_SYSTEM,
    prompt: buildAgentPrompt({
      name: page.title,
      instructions: agent.approvedText,
      sources,
      written: await listWritten(db, page.id),
      about: about && asked && { ...asked, reason: about.reason },
      fillable,
      isPublic,
      today: new Date(),
      timeZone: agent.timeZone,
    }),
    tools: agentTools(fill),
    ...(agent.webSearch ? webFor(model, agent.timeZone) : {}),
    limit: run.cost,
    turnsMax: TURNS_MAX,
    signal,
    onText: (text) => {
      report += text;
      reply.push(text);
    },
    onFound: (found) => {
      restart();
      urls.learn(found);
    },
    onCited: (source) => urls.cite(source),
    runTool: async (call) => {
      restart();
      const { text, read } = await hands.use(call);
      if (read && read !== about?.page.id) await remember([read]);
      return text;
    },
  });
  return {
    talk,
    async run() {
      const problem = await talk.run();
      reply.end();
      return problem;
    },
    report: () => report,
  };
}

/** どの行で頼まれたのでもない、ページの全体。 */
async function readWhole(db: Database, pageId: string): Promise<AskedDocument> {
  const { document, seq } = await loadDocument(db, pageId);
  const facts = document.facts();
  const lines = seq > 0 ? readDocument(document.encode()) : [];
  document.destroy();
  return { facts, lines, question: -1, agent: null, reply: -1 };
}

/**
 * 予定の時刻が来たか、待っていたことがページに起きたか、「今すぐ実行」を押されたエージェントを、1回働かせる。
 * 書いたものは、仮のページ、提案、きっかけになったページの空だった欄のどれかになる。
 */
export async function workAsAgent(
  db: Database,
  model: Model,
  run: Run,
  { project, page: place }: Place,
  findPicture: FindPicture,
): Promise<RunResult> {
  // 前の回が、途中で落ちている。やり直すと、同じことを2回書いてしまう。
  if (await hasWritten(db, run)) return { status: 'failed', problem: 'interrupted' };
  const isAbout = isTriggered(run);
  const page = isAbout ? await getPage(db, project, run.agentId ?? '') : place;
  const abort = new AbortController();
  const reads = new Set<string>();
  const work = await prepareAgent({
    db,
    model,
    run,
    project,
    page,
    about: isAbout
      ? { reason: run.change ?? 'added', page: place, asked: await readWhole(db, place.id) }
      : null,
    findPicture,
    signal: abort.signal,
    urls: new SeenUrls(),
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
    problem = await work.run();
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

/** エージェントのページの「実行履歴」に出す一言。ただの文字として出すので、リンクは名前だけにする。 */
export const noteOf = (report: string) =>
  [
    ...report
      .replace(/\[([^[\]]+)\]\(https?:[^)\s]*\)/g, '$1')
      .replace(/\s+/g, ' ')
      .trim(),
  ]
    .slice(0, NOTE_MAX)
    .join('');

/** 途中で落ちた回が、もう何かを書いていたか。 */
export async function hasWritten(db: Database, run: Run): Promise<boolean> {
  if (run.writes.length || run.fills.length) return true;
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
