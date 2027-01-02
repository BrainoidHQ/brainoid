import {
  CHAT_TURNS_MAX,
  type Chat,
  type ChatSummary,
  isActiveReply,
  type ProjectSummary,
} from '@brainoid/notes-contract';
import { parseMarkdown, referencesOf, tidyAnswer } from '@brainoid/notes-document';
import type { Database, Queryable } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { indexOwnEdits } from '../notes/indexing.ts';
import { listTitles } from '../notes/notes.ts';
import { withAccess } from '../projects/access.ts';
import { agentRuns, chats, chatTurns } from '../schema.ts';
import { requireAi } from './agents.ts';
import type { Model } from './model.ts';
import { runInPrivate } from './private-talk.ts';
import {
  buildChatPrompt,
  CHAT_SYSTEM,
  type PastTurn,
  RECENT_NOTES,
  TIME_ZONE,
  TOOLS,
} from './prompt.ts';
import {
  type AskingDependencies,
  giveUpAbandoned,
  handOver,
  listActive,
  lockBudget,
  type Run,
  type RunResult,
  recordReads,
  requireBudget,
  requireRoom,
  titlesOf,
} from './runs.ts';
import { Talk } from './talk.ts';
import { readWithTool, textOf } from './tools.ts';
import { ALLOW_URL, SeenUrls, webFor } from './web.ts';

/**
 * ノートを開かずに、プロジェクトの全体について聞くチャット。
 *
 * AIにできるのは、同じプロジェクトとWebを読むことだけで、ノートには何も書かない。
 * 会話は話した本人にだけ見せ、消せば文章は残さない。費用は、返事と同じく、聞いた人の分から引く。
 */

const LISTED = 200;
const TITLE_MAX = 60;
const TIME_LIMIT_MS = 5 * 60_000;
/** 何も渡さずに始まるので、ノートの中で聞かれたときより、多めに調べてよい。 */
const TURNS_MAX = 8;
/** 最初に渡す、最近のノートの名前の数。 */
const TITLES_MAX = 100;
/** 前のやり取りから渡す量。新しいものから入れる。 */
const HISTORY_CHARACTERS = 12_000;
const ANSWER_CHARACTERS = 4_000;

/** 話した本人の会話だけ。ほかの人には、あることも知らせない。 */
const isOwn = (project: ProjectSummary, userId: string) =>
  and(eq(chats.projectId, project.id), eq(chats.userId, userId));

const toSummary = ({ id, title, updatedAt }: typeof chats.$inferSelect): ChatSummary => ({
  id,
  title,
  updatedAt: updatedAt.toISOString(),
});

async function findChat(
  db: Queryable,
  project: ProjectSummary,
  userId: string,
  chatId: string,
): Promise<typeof chats.$inferSelect> {
  const [chat] = await db
    .select()
    .from(chats)
    .where(and(eq(chats.id, chatId), isOwn(project, userId)));
  if (!chat) throw new AppError('not_found', 'この会話は見つかりません');
  return chat;
}

const listTurns = (db: Queryable, chatId: string) =>
  db
    .select({ run: agentRuns, question: chatTurns.question, answer: chatTurns.answer })
    .from(chatTurns)
    .innerJoin(agentRuns, eq(agentRuns.id, chatTurns.runId))
    .where(eq(chatTurns.chatId, chatId))
    .orderBy(asc(agentRuns.createdAt), asc(agentRuns.id));

export async function listChats(
  db: Database,
  project: ProjectSummary,
  userId: string,
): Promise<ChatSummary[]> {
  const rows = await db
    .select()
    .from(chats)
    .where(isOwn(project, userId))
    .orderBy(desc(chats.updatedAt))
    .limit(LISTED);
  return rows.map(toSummary);
}

export async function getChat(
  db: Database,
  project: ProjectSummary,
  userId: string,
  chatId: string,
): Promise<Chat> {
  const chat = await findChat(db, project, userId, chatId);
  await giveUpAbandoned(db);
  const turns = await listTurns(db, chatId);
  const titles = await titlesOf(
    db,
    turns.flatMap(({ run }) => run.reads),
  );
  return {
    ...toSummary(chat),
    turns: turns.map(({ run, question, answer }) => ({
      id: run.id,
      question,
      answer,
      status: run.status,
      problem: run.problem,
      reads: run.reads.flatMap((id) => {
        const title = titles.get(id);
        return title === undefined ? [] : [{ id, title }];
      }),
    })),
  };
}

/** 聞く。会話のIDを省くと、新しい会話を始める。 */
export async function askInChat(
  deps: AskingDependencies,
  project: ProjectSummary,
  userId: string,
  question: string,
  chatId: string | null = null,
): Promise<Chat> {
  const { db, env } = deps;
  const enqueue = requireAi(deps, project);
  if (chatId) await findChat(db, project, userId, chatId);
  const run = await withAccess(db, project, userId, async (tx) => {
    await lockBudget(tx);
    await giveUpAbandoned(tx);
    const current = await listActive(tx, project.id);
    if (current.some((one) => one.purpose === 'chat' && one.question === chatId)) {
      throw new AppError('ai_busy', '現在の回答が終わってから、続けて質問してください');
    }
    requireRoom(current);
    const reserved = await requireBudget(tx, env, userId, 'chat');
    const id = chatId ? await continueChat(tx, chatId) : await startChat(tx);
    const [created] = await tx
      .insert(agentRuns)
      .values({
        ...reserved,
        projectId: project.id,
        userId,
        question: id,
        purpose: 'chat',
      })
      .returning();
    const run = created as Run;
    await tx.insert(chatTurns).values({ runId: run.id, chatId: id, question });
    return run;
  });
  await handOver(db, enqueue, run);
  return getChat(db, project, userId, run.question);

  async function startChat(tx: Queryable): Promise<string> {
    const [chat] = await tx
      .insert(chats)
      .values({ projectId: project.id, userId, title: titleFrom(question) })
      .returning({ id: chats.id });
    return chat?.id as string;
  }
}

async function continueChat(tx: Queryable, chatId: string): Promise<string> {
  if ((await tx.$count(chatTurns, eq(chatTurns.chatId, chatId))) >= CHAT_TURNS_MAX) {
    throw new AppError('bad_request', 'この会話は長くなりすぎました。新しい会話で質問してください');
  }
  await tx.update(chats).set({ updatedAt: new Date() }).where(eq(chats.id, chatId));
  return chatId;
}

function titleFrom(question: string): string {
  const characters = [...question.replace(/\s+/g, ' ').trim()];
  return characters.length > TITLE_MAX
    ? `${characters.slice(0, TITLE_MAX).join('')}…`
    : characters.join('');
}

/** 答えるのをやめてもらう。もう終わっていれば、何もしない。書けた分は残る。 */
export async function stopAnswering(
  db: Database,
  project: ProjectSummary,
  userId: string,
  chatId: string,
): Promise<void> {
  await findChat(db, project, userId, chatId);
  await requestStop(db, chatId);
}

/** 会話を消す。答えている途中なら、そこで止める。費用の記録だけが残る。 */
export async function deleteChat(
  db: Database,
  project: ProjectSummary,
  userId: string,
  chatId: string,
): Promise<void> {
  await findChat(db, project, userId, chatId);
  await requestStop(db, chatId);
  await db.delete(chats).where(eq(chats.id, chatId));
}

const requestStop = (db: Database, chatId: string) =>
  db
    .update(agentRuns)
    .set({ stopRequested: true })
    .where(
      inArray(
        agentRuns.id,
        db.select({ id: chatTurns.runId }).from(chatTurns).where(eq(chatTurns.chatId, chatId)),
      ),
    );

// ---- 働く側 ----

export async function answerInChat(
  db: Database,
  model: Model,
  run: Run,
  project: ProjectSummary,
): Promise<RunResult> {
  const turns = await listTurns(db, run.question);
  const asked = turns.find((turn) => turn.run.id === run.id);
  if (!asked) return { status: 'stopped', cost: 0 };
  // 聞いた人が直前に書いたことも、検索と一覧に入れてから読む。
  if (run.userId) await indexOwnEdits(db, project.id, run.userId);
  const history = recent(turns.filter((turn) => turn !== asked && !isActiveReply(turn.run)));
  const { titles, total } = await listTitles(db, project, TITLES_MAX);

  // 前の答えにあるURLは、そのとき確かめてあるので、続けて使ってよい。
  const urls = new SeenUrls();
  urls.learnNoted(linksIn(asked.question));
  for (const { urls: noted } of history) urls.learnNoted(noted);

  let written = '';
  const reads = new Set<string>();
  const stopping = new AbortController();
  const timeout = AbortSignal.timeout(TIME_LIMIT_MS);
  const talk = new Talk({
    model,
    system: CHAT_SYSTEM,
    prompt: buildChatPrompt({
      project: project.name,
      titles,
      total,
      history,
      question: asked.question,
      today: new Date(),
    }),
    tools: [...TOOLS, RECENT_NOTES],
    ...webFor(model, TIME_ZONE),
    limit: run.cost,
    turnsMax: TURNS_MAX,
    signal: AbortSignal.any([stopping.signal, timeout]),
    onText: (text) => {
      written += text;
    },
    onFound: (found) => {
      urls.learn(found);
      // 調べる前に何か書いていたら、続きは次の行から。
      if (written) written += '\n';
    },
    onCited: (source) => urls.cite(source),
    runTool: async (call) => {
      if (call.name === ALLOW_URL.name) return urls.allow(textOf(call.input, 'url', 2_000));
      const { text, read, urls: noted = [] } = await readWithTool(db, project, call);
      urls.learnNoted(noted);
      if (read && !reads.has(read)) await recordReads(db, run, [...reads.add(read)]);
      return text;
    },
  });
  const read = () => tidyAnswer(written, (target) => urls.isUnseen(target));
  const save = (answer: string) =>
    db.update(chatTurns).set({ answer }).where(eq(chatTurns.runId, run.id));
  const result = await runInPrivate(db, run, { talk, stopping, timeout, read, save });

  // 途中で終わっても、書けた分と、もとにしたノートは残す。
  const credits = written.trim() ? urls.creditsFor(written) : '';
  if (credits) written += `\n${credits}`;
  const answer = read();
  await save(answer);
  const { isStopped, usage, cost } = result;
  const problem = result.problem ?? (answer || isStopped ? null : 'busy');
  return { status: isStopped ? 'stopped' : problem ? 'failed' : 'done', problem, usage, cost };
}

const linksIn = (markdown: string) => referencesOf(parseMarkdown(markdown)).links;

/** 新しいものから、量の上限まで。並べる順は、話した順に戻す。 */
function recent(turns: readonly PastTurn[]): (PastTurn & { urls: string[] })[] {
  const kept: (PastTurn & { urls: string[] })[] = [];
  let left = HISTORY_CHARACTERS;
  for (const { question, answer } of turns.toReversed()) {
    // URLは、切る前の答えから読む。途中で切ると、コードの中に書いてあったURLを、リンクと取り違える。
    const turn = { question, answer: answer.slice(0, ANSWER_CHARACTERS), urls: linksIn(answer) };
    left -= question.length + turn.answer.length;
    if (left < 0) break;
    kept.unshift(turn);
  }
  return kept;
}
