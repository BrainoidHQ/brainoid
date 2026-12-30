import { createHash } from 'node:crypto';
import type {
  AgentCheck,
  AgentPermission,
  ImpossiblePart,
  ProjectSummary,
} from '@brainoid/contract';
import { and, desc, eq, gt, inArray, or, sql } from 'drizzle-orm';
import type { Database, Queryable } from '../db/client.ts';
import { agentRuns } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { log } from '../log.ts';
import { indexNote } from '../notes/indexing.ts';
import { getNote } from '../notes/notes.ts';
import { withAccess } from '../projects/access.ts';
import { requireOwner } from '../projects/projects.ts';
import { describeAgent } from './agent-tools.ts';
import { readAgentNote, requireAi } from './agents.ts';
import { type Model, ModelError } from './model.ts';
import { buildCheckPrompt, buildCheckSystem, CHECK_TOOLS, IMPOSSIBLE_MAX } from './prompt.ts';
import {
  type AskingDependencies,
  active,
  announce,
  giveUpAbandoned,
  handOver,
  lockBudget,
  type NoteRun,
  type Run,
  type RunResult,
  requireAgentBudget,
} from './runs.ts';
import { Talk } from './talk.ts';
import { textOf } from './tools.ts';

/**
 * エージェントの指示に、できないことが書かれていないかを、承認する前にAIが確かめる。
 *
 * 承認する人への知らせで、守りではない。見落としても、できないことはできないまま（agent-tools.ts）。
 * だから、確かめられなくても、承認は止めない。
 */

/** 1回に使ってよいドル。ふつうは数セントまでで済む。使った分は、エージェントの分として、確かめた人から引く。 */
const CHECK_USD = 0.1;
const TURNS_MAX = 3;
/** 押した人が、画面の前で待っている。 */
const TIME_LIMIT_MS = 30_000;
/** 同じ指示なら、しばらくは確かめ直さない。 */
const FRESH = sql`now() - interval '1 hour'`;
const QUOTE_MAX = 200;
const REASON_MAX = 300;

const systemFor = (permission: AgentPermission, canReadArticles?: boolean) =>
  buildCheckSystem(describeAgent(permission, canReadArticles));

/**
 * 何を確かめたかの印。指示か、エージェントにできることが変わると、違う印になる。
 * APIとworkerの両方で計算する。記事を丸ごと読めるかは、workerしか知らないので、印には入れない。
 */
const markOf = (text: string, permission: AgentPermission): string =>
  `check:${createHash('sha256')
    .update(JSON.stringify([systemFor(permission), CHECK_TOOLS, text]))
    .digest('hex')}`;

/** 記録に残した、確かめたときの許し方。 */
const permissionOf = ({ checked }: Run): AgentPermission => ({
  webSearch: checked?.webSearch ?? false,
  fillsProperties: checked?.fillsProperties ?? false,
});
const PERMISSIONS: readonly AgentPermission[] = [true, false].flatMap((webSearch) =>
  [true, false].map((fillsProperties) => ({ webSearch, fillsProperties })),
);

/** いまの指示を、確かめている途中か、確かめ終わった記録。 */
async function findRun(
  db: Queryable,
  noteId: string,
  marks: readonly string[],
): Promise<Run | null> {
  const [run] = await db
    .select()
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.noteId, noteId),
        inArray(agentRuns.question, [...marks]),
        gt(agentRuns.createdAt, FRESH),
        or(active, eq(agentRuns.status, 'done')),
      ),
    )
    .orderBy(desc(agentRuns.createdAt))
    .limit(1);
  return run ?? null;
}

const toCheck = (text: string, run: Run): AgentCheck => ({
  text,
  ...permissionOf(run),
  status: run.status,
  impossible: run.checked?.impossible ?? null,
});

/** いまの指示を確かめた結果。まだ確かめていないか、確かめられなかったか、そのあとに指示が変わっていればnull。 */
export async function findCheck(
  db: Database,
  project: ProjectSummary,
  noteId: string,
): Promise<AgentCheck | null> {
  await getNote(db, project, noteId);
  await giveUpAbandoned(db);
  const note = await readAgentNote(db, noteId);
  if (!note) return null;
  const run = await findRun(
    db,
    noteId,
    PERMISSIONS.map((permission) => markOf(note.text, permission)),
  );
  return run && toCheck(note.text, run);
}

/** 所有者が見ている指示を、確かめてもらう。もう確かめてあれば、その結果を返す。 */
export async function requestCheck(
  deps: AskingDependencies,
  project: ProjectSummary,
  userId: string,
  noteId: string,
  { text, ...permission }: { text: string } & AgentPermission,
): Promise<AgentCheck> {
  requireOwner(project);
  const enqueue = requireAi(deps, project);
  await getNote(deps.db, project, noteId);
  // 承認するときと同じ形にそろえてから、見比べる。
  await indexNote(deps.db, noteId);
  if ((await readAgentNote(deps.db, noteId))?.text !== text) {
    throw new AppError(
      'agent_changed',
      '確かめている間に、指示が変わりました。もう一度読んでから、承認してください',
    );
  }
  const question = markOf(text, permission);
  const { run, isNew } = await withAccess(deps.db, project, userId, async (tx, current) => {
    requireOwner(current);
    await lockBudget(tx);
    await giveUpAbandoned(tx);
    const same = await findRun(tx, noteId, [question]);
    if (same) return { run: same, isNew: false };
    const limit = Math.min(CHECK_USD, deps.env.AI_AGENT_RUN_USD);
    const cost = await requireAgentBudget(tx, deps.env, userId, userId, limit);
    const [created] = await tx
      .insert(agentRuns)
      .values({
        projectId: project.id,
        noteId,
        agentId: noteId,
        userId,
        payerId: userId,
        question,
        checked: { ...permission, impossible: null },
        cost,
      })
      .returning();
    return { run: created as Run, isNew: true };
  });
  if (isNew) {
    await handOver(deps.db, enqueue, run);
    await announce(deps.db, run);
  }
  return toCheck(text, run);
}

/** 働く側。指示を読むだけで、ノートやWebは読まず、何も書かない。 */
export async function checkInstructions(
  db: Database,
  model: Model,
  run: NoteRun,
): Promise<RunResult> {
  const permission = permissionOf(run);
  const note = await readAgentNote(db, run.noteId);
  if (!note || markOf(note.text, permission) !== run.question)
    return { status: 'stopped', cost: 0 };

  const impossible: ImpossiblePart[] = [];
  const signal = AbortSignal.timeout(TIME_LIMIT_MS);
  const talk = new Talk({
    model,
    system: systemFor(permission, model.canReadArticles),
    prompt: buildCheckPrompt(note.text),
    tools: CHECK_TOOLS,
    limit: run.cost,
    turnsMax: TURNS_MAX,
    signal,
    onText: () => {},
    runTool: async ({ name, input }) => {
      if (name !== 'point_out') return 'その道具はありません。';
      const part = readPart(input, note.text);
      if (part && impossible.length < IMPOSSIBLE_MAX) impossible.push(part);
      return '受け取りました。ほかになければ、「なし」とだけ書いて終わってください。';
    },
  });
  let problem: RunResult['problem'];
  try {
    problem = await talk.run();
  } catch (error) {
    if (error instanceof ModelError) {
      problem = error.problem;
      log.warn({ err: error, runId: run.id }, '指示を確かめるAIを、呼び出せませんでした');
    } else if (signal.aborted) problem = 'too_long';
    else throw error;
  }
  // 途中で終わっても、見つけた分は伝える。何も見つけていなければ、できないことがないとは言えない。
  const isDone = !problem || impossible.length > 0;
  return {
    status: isDone ? 'done' : 'failed',
    problem: isDone ? null : problem,
    ...(isDone ? { checked: { ...permission, impossible } } : {}),
    usage: talk.total(),
    cost: talk.cost(),
  };
}

/** AIの指摘を、画面に出せる形にする。指示にない文字を、書かれていたかのように見せない。 */
function readPart(input: Record<string, unknown>, text: string): ImpossiblePart | null {
  const reason = flat(textOf(input, 'reason', REASON_MAX));
  if (!reason) return null;
  const quote = flat(textOf(input, 'quote', QUOTE_MAX));
  return { quote: flat(text).includes(quote) ? quote : '', reason };
}

const flat = (text: string) => text.replace(/\s+/g, ' ').trim();
