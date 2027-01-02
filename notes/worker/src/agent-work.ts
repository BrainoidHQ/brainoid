import type { NoteChange, NoteKind, ProjectSummary, ReplyProblem } from '@brainoid/contract';
import { parseMarkdown, referencesOf } from '@brainoid/document';
import { type AskedDocument, readDocument } from '@brainoid/document/server';
import { desc, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { agentRuns, linkSuggestions, notes } from '../db/schema.ts';
import { log } from '../log.ts';
import { loadDocument } from '../notes/content.ts';
import { listEmptyProperties } from '../notes/filling.ts';
import { getNote } from '../notes/notes.ts';
import { isPublished } from '../notes/publishing.ts';
import { AgentReply } from './agent-reply.ts';
import { AgentHands, agentTools, type FillTask } from './agent-tools.ts';
import { agentStatus, findAgent, isTriggered, readAgentNote } from './agents.ts';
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
const REMEMBERED_NOTES = 40;

interface AgentTask {
  db: Database;
  model: Model;
  run: Run;
  project: ProjectSummary;
  /** エージェントのノート。 */
  note: { id: string; title: string; kind: NoteKind };
  /** 働くきっかけになったノート。メンションで頼まれたか、追加されたか、変わったか。予定の仕事ならnull。 */
  about: {
    reason: 'asked' | 'added' | NoteChange;
    note: { id: string; title: string; kind: NoteKind };
    asked: AskedDocument;
  } | null;
  findPicture: FindPicture;
  signal: AbortSignal;
  urls: SeenUrls;
  /** 読んだノートを記録に残す。 */
  remember(noteIds: readonly string[]): Promise<void>;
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
 * 空のプロパティを埋められるのは、きっかけになったノートだけ。
 */
export async function prepareAgent(task: AgentTask): Promise<AgentWork | null> {
  const { db, model, run, project, note, about, signal, urls, remember } = task;
  // 頼まれてから始まるまでの間にも、指示や権限は変わりうる。始める直前に、もう一度確かめる。
  const agent = await findAgent(db, note.id);
  if (!agent || (await agentStatus(db, agent, await readAgentNote(db, note.id))) !== 'active') {
    return null;
  }
  const own = await readWhole(db, note.id);
  const limit = contextLimit(run.cost, model) / (about ? 2 : 1);
  const context = await gatherContext(db, project, note, own, limit);
  const asked = about && (await gatherContext(db, project, about.note, about.asked, limit));
  const known = new Set([note.id, about?.note.id]);
  const sources = [...context.sources, ...(asked?.sources ?? [])].filter(({ id }) => {
    const isNew = !known.has(id);
    known.add(id);
    return isNew;
  });
  await remember(sources.map((source) => source.id));

  const isAsked = about?.reason === 'asked';
  const canFill = agent.fillsProperties && about?.note.kind === 'note';
  const isPublic = canFill && !isAsked && (await isPublished(db, about.note.id));
  const fillable =
    canFill && !isPublic ? await listEmptyProperties(db, project, about.note.id) : [];
  const fill: FillTask | null =
    canFill && fillable.length
      ? { noteId: about.note.id, isAsked, findPicture: agent.webSearch ? task.findPicture : null }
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
      name: note.title,
      instructions: agent.approvedText,
      sources,
      written: await listWritten(db, note.id),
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
      if (read && read !== about?.note.id) await remember([read]);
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

/** どの行で頼まれたのでもない、ノートの全体。 */
async function readWhole(db: Database, noteId: string): Promise<AskedDocument> {
  const { document, seq } = await loadDocument(db, noteId);
  const facts = document.facts();
  const lines = seq > 0 ? readDocument(document.encode()) : [];
  document.destroy();
  return { facts, lines, question: -1, agent: null, reply: -1 };
}

/**
 * 予定の時刻が来たか、待っていたことがノートに起きたか、「今すぐ実行」を押されたエージェントを、1回働かせる。
 * 書いたものは、仮のノート、提案、きっかけになったノートの空だった欄のどれかになる。
 */
export async function workAsAgent(
  db: Database,
  model: Model,
  run: Run,
  { project, note: place }: Place,
  findPicture: FindPicture,
): Promise<RunResult> {
  // 前の回が、途中で落ちている。やり直すと、同じことを2回書いてしまう。
  if (await hasWritten(db, run)) return { status: 'failed', problem: 'interrupted' };
  const isAbout = isTriggered(run);
  const note = isAbout ? await getNote(db, project, run.agentId ?? '') : place;
  const abort = new AbortController();
  const reads = new Set<string>();
  const work = await prepareAgent({
    db,
    model,
    run,
    project,
    note,
    about: isAbout
      ? { reason: run.change ?? 'added', note: place, asked: await readWhole(db, place.id) }
      : null,
    findPicture,
    signal: abort.signal,
    urls: new SeenUrls(),
    remember: async (noteIds) => {
      const before = reads.size;
      for (const id of noteIds) reads.add(id);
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
      .catch((err: unknown) =>
        log.warn({ err, runId: run.id }, '処理中であることを通知できませんでした'),
      );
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
    summary: summaryOf(work.report()),
    usage: work.talk.total(),
    cost: work.talk.cost(),
  };
}

/** エージェントのノートの「実行履歴」に出す一言。ただの文字として出すので、リンクは名前だけにする。 */
export const summaryOf = (report: string) =>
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

/** このエージェントが、前の回までに作ったノートのタイトル。消されたものも、また書かないように含める。 */
async function listWritten(db: Database, agentNoteId: string): Promise<string[]> {
  const written = db
    .select({ id: sql<string>`unnest(${agentRuns.writes})` })
    .from(agentRuns)
    .where(eq(agentRuns.agentId, agentNoteId));
  const rows = await db
    .select({ title: notes.title })
    .from(notes)
    .where(inArray(notes.id, written))
    .orderBy(desc(notes.createdAt))
    .limit(REMEMBERED_NOTES);
  return rows.map((row) => row.title);
}
