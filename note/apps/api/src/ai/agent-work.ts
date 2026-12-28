import type { ReplyProblem } from '@brainoid/contract';
import { readDocument } from '@brainoid/document/server';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { agentRuns, linkSuggestions, pages } from '../db/schema.ts';
import { log } from '../log.ts';
import { loadDocument } from '../pages/content.ts';
import { AGENT_TOOLS, AgentHands } from './agent-tools.ts';
import { agentStatus, findAgent, readAgentPage } from './agents.ts';
import { contextLimit, gatherContext } from './context.ts';
import { type Model, ModelError } from './model.ts';
import { AGENT_SYSTEM, buildAgentPrompt } from './prompt.ts';
import { type Run, type RunResult, recordReads, renewRun, TooLong } from './runs.ts';
import { Talk } from './talk.ts';
import type { Place } from './work.ts';

const TIME_LIMIT_MS = 8 * 60_000;
const CHECK_INTERVAL_MS = 1_000;
const TURNS_MAX = 24;
/** 1回のやり取りで、続けてWebを検索してよい数。 */
const SEARCHES_PER_TURN = 3;
const NOTE_MAX = 300;
/** 同じニュースを毎日書かないように、前に書いたものを見せる。 */
const REMEMBERED_PAGES = 40;

/** エージェントを1回働かせる。書いたものは、すべて仮のページか、提案になる。 */
export async function workAsAgent(
  db: Database,
  model: Model,
  run: Run,
  { project, page }: Place,
): Promise<RunResult> {
  // 頼まれてから始まるまでの間にも、指示や権限は変わりうる。始める直前に、もう一度確かめる。
  const agent = await findAgent(db, page.id);
  const instructions = await readAgentPage(db, page.id);
  if (!agent || (await agentStatus(db, agent, instructions)) !== 'active') {
    return { status: 'stopped', cost: 0 };
  }
  // 前の回が、途中で落ちている。やり直すと、同じことを2回書いてしまう。
  if (await hasWritten(db, run)) return { status: 'failed', problem: 'interrupted' };

  const { document, seq } = await loadDocument(db, page.id);
  const facts = document.facts();
  const lines = seq > 0 ? readDocument(document.encode()) : [];
  document.destroy();
  const asked = { facts, lines, question: -1, reply: -1 };
  const context = await gatherContext(db, project, page, asked, contextLimit(run.cost, model));
  const reads = new Set(context.sources.map((source) => source.id));
  await recordReads(db, run, [...reads]);

  const hands = new AgentHands(db, project, run);
  hands.learnFrom(agent.approvedText);
  for (const source of context.sources) hands.learnFrom(source.text);

  const abort = new AbortController();
  let isStopped = false;
  let note = '';
  const talk = new Talk({
    model,
    system: AGENT_SYSTEM,
    prompt: buildAgentPrompt({
      name: page.title,
      instructions: agent.approvedText,
      context,
      written: await listWritten(db, page.id),
      today: new Date(),
      timeZone: agent.timeZone,
    }),
    tools: AGENT_TOOLS,
    ...(agent.webSearch
      ? { webSearch: { maxUses: SEARCHES_PER_TURN, timeZone: agent.timeZone } }
      : {}),
    limit: run.cost,
    turnsMax: TURNS_MAX,
    signal: abort.signal,
    // 最後に書いた文章だけが報告になる。道具を使う前の独り言は、そのつど捨てる。
    onText: (text) => {
      note += text;
    },
    onFound: (urls) => {
      note = '';
      hands.learnUrls(urls);
    },
    runTool: async (call) => {
      note = '';
      const { text, read } = await hands.use(call);
      if (read && !reads.has(read)) {
        reads.add(read);
        await recordReads(db, run, [...reads]);
      }
      return text;
    },
  });

  const checking = setInterval(() => {
    renewRun(db, run.id)
      .then(({ stopRequested }) => {
        if (!stopRequested) return;
        isStopped = true;
        abort.abort();
      })
      .catch((err: unknown) => log.warn({ err, runId: run.id }, '生きていると知らせられません'));
  }, CHECK_INTERVAL_MS);
  const timeout = setTimeout(() => abort.abort(new TooLong()), TIME_LIMIT_MS);
  let problem: ReplyProblem | null = null;
  try {
    problem = await talk.run();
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
    note: [...note.replace(/\s+/g, ' ').trim()].slice(0, NOTE_MAX).join(''),
    usage: talk.total(),
    cost: talk.cost(),
  };
}

async function hasWritten(db: Database, run: Run): Promise<boolean> {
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
    .where(and(eq(agentRuns.pageId, agentPageId), eq(agentRuns.question, '')));
  const rows = await db
    .select({ title: pages.title })
    .from(pages)
    .where(inArray(pages.id, written))
    .orderBy(desc(pages.createdAt))
    .limit(REMEMBERED_PAGES);
  return rows.map((row) => row.title);
}
