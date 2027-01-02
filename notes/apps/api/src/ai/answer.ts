import { setTimeout as sleep } from 'node:timers/promises';
import type { NoteSummary, ReplyProblem } from '@brainoid/contract';
import { readAsked } from '@brainoid/document/server';
import type { Database } from '../db/client.ts';
import { AppError } from '../http/errors.ts';
import { log } from '../log.ts';
import { indexNote, indexOwnEdits } from '../notes/indexing.ts';
import { getNote } from '../notes/notes.ts';
import { AGENT_TIME_LIMIT_MS, hasWritten, prepareAgent, summaryOf } from './agent-work.ts';
import { contextLimit, gatherContext } from './context.ts';
import { type Model, ModelError } from './model.ts';
import { Pacer } from './pacer.ts';
import { NoteParticipant } from './participant.ts';
import type { FindPicture } from './pictures.ts';
import { NO_USAGE } from './pricing.ts';
import { buildPrompt, SYSTEM, TIME_ZONE, TOOLS } from './prompt.ts';
import { type NoteRun, type RunResult, recordReads, renewRun, TooLong } from './runs.ts';
import { searchCost, Talk } from './talk.ts';
import { readWithTool, textOf } from './tools.ts';
import { ALLOW_URL, SEARCHES_MAX, SeenUrls, webFor } from './web.ts';
import type { Place } from './work.ts';

/** 届いた文字を、本文に書き足す間隔。1回ごとに保存するので、短くするほどデータベースの仕事が増える。 */
const WRITE_INTERVAL_MS = 100;
/** 書くものがなくても、消されていないか、止められていないかを見る間隔。 */
const CHECK_INTERVAL_MS = 1_000;
/** 考えている間も、ここにいると知らせ続ける間隔。 */
const APPEAR_INTERVAL_MS = 20_000;
/** 返事1つにかけてよい時間。 */
const TIME_LIMIT_MS = 5 * 60_000;
const TURNS_MAX = 6;

/** メンションの行に、AIかエージェントとして返事を書く。思わぬ失敗は例外になり、列がもう一度渡してくる。 */
export async function answer(
  db: Database,
  model: Model,
  run: NoteRun,
  place: Place,
  findPicture: FindPicture,
): Promise<RunResult> {
  const agent = run.agentId ? await getNote(db, place.project, run.agentId) : null;
  const urls = new SeenUrls();
  const participant = await NoteParticipant.join(db, {
    ...run,
    agent,
    isUnwanted: (target) => urls.isUnseen(target),
  });
  try {
    const answering = new Answering(db, model, run, place, participant, agent, urls, findPicture);
    return await answering.complete();
  } finally {
    await participant
      .leave()
      .catch((err: unknown) => log.warn({ err }, '退出を通知できませんでした'));
    await indexNote(db, run.noteId).catch((err: unknown) =>
      log.error({ err, noteId: run.noteId }, '一覧やリンクに反映できませんでした'),
    );
  }
}

class Answering {
  private readonly db: Database;
  private readonly model: Model;
  private readonly run: NoteRun;
  private readonly place: Place;
  private readonly participant: NoteParticipant;
  /** 頼まれたエージェントのノート。AIに聞いたのならnull。 */
  private readonly agent: NoteSummary | null;
  private readonly urls: SeenUrls;
  private readonly findPicture: FindPicture;
  private readonly abort = new AbortController();
  /** 書くと決まった返事の全体と、そのうちまだ書いていない分。 */
  private text = '';
  private readonly pending = new Pacer();
  private isStopped = false;
  private failure: unknown = null;
  private work: Promise<void> = Promise.resolve();
  private isWorking = false;
  private checkedAt = 0;
  private appearedAt = Date.now();
  private conversation: Talk | null = null;
  private summary = '';
  private readonly reads = new Set<string>();

  constructor(
    db: Database,
    model: Model,
    run: NoteRun,
    place: Place,
    participant: NoteParticipant,
    agent: NoteSummary | null,
    urls: SeenUrls,
    findPicture: FindPicture,
  ) {
    this.db = db;
    this.model = model;
    this.run = run;
    this.place = place;
    this.participant = participant;
    this.agent = agent;
    this.urls = urls;
    this.findPicture = findPicture;
  }

  async complete(): Promise<RunResult> {
    const { participant } = this;
    let isReady = false;
    await participant.sync(async (writer) => {
      isReady = await writer.begin(this.run.question);
    });
    if (!isReady) return { status: 'stopped', cost: 0 };
    // 前の回が書きかけて止まっている。書き直すと、間に人が書いた文字を巻き込む。
    if (participant.writer.hasStarted()) return { status: 'failed', problem: 'interrupted' };
    if (this.agent && (await hasWritten(this.db, this.run))) {
      await participant.sync((writer) => writer.withdraw());
      return { status: 'failed', problem: 'interrupted' };
    }
    await participant.appear();

    const ticking = setInterval(() => this.tick(), WRITE_INTERVAL_MS);
    const limit = this.agent ? AGENT_TIME_LIMIT_MS : TIME_LIMIT_MS;
    const timeout = setTimeout(() => this.abort.abort(new TooLong()), limit);
    let problem: ReplyProblem | null = null;
    try {
      problem = await (this.agent ? this.workAs(this.agent) : this.talk());
      clearTimeout(timeout);
      await this.showAll();
    } catch (error) {
      if (this.failure) throw this.failure;
      if (error instanceof ModelError) {
        problem = error.problem;
        const level = problem === 'busy' ? 'warn' : 'error';
        log[level]({ err: error, runId: this.run.id }, 'AIを呼び出せませんでした');
      } else if (this.abort.signal.reason instanceof TooLong) problem = 'too_long';
      else if (!this.isStopped) throw error;
    } finally {
      clearInterval(ticking);
      clearTimeout(timeout);
      await this.work;
    }
    if (this.failure) throw this.failure;
    // 途中で止めても、書けた分のもとにしたノートは示す。
    const credits = this.text.trim() ? this.urls.creditsFor(this.text) : '';
    if (credits) this.append(`\n${credits}`);

    let isEmpty = false;
    const ending = participant.sync(async (writer) => {
      if (writer.isRemoved()) this.isStopped = true;
      else {
        await writer.write(this.pending.takeAll());
        await writer.end();
        isEmpty = !writer.hasStarted();
        if (isEmpty) await writer.withdraw();
      }
    });
    await ending.catch((error: unknown) => {
      // 頼んだ人が外れて止まったのなら、もう何も書けない。使った費用だけを残す。
      if (!this.isStopped || !(error instanceof AppError)) throw error;
    });
    // 何も書かずに終わったら、うまくいったことにはしない。
    if (isEmpty && !this.isStopped) problem ??= 'busy';
    return {
      status: this.isStopped ? 'stopped' : problem ? 'failed' : 'done',
      problem: this.isStopped ? null : problem,
      usage: this.conversation?.total() ?? NO_USAGE,
      cost: this.conversation?.cost() ?? 0,
      summary: this.summary,
    };
  }

  // ---- AIとのやり取り ----

  private async talk(): Promise<ReplyProblem | null> {
    const { db, model, place, participant, run, urls } = this;
    // 聞いた人が直前に書いたことも、検索と一覧に入れてから読む。
    if (run.userId) await indexOwnEdits(db, place.project.id, run.userId);
    const asked = readAsked(participant.state(), run.question, run.id);
    const context = await gatherContext(
      db,
      place.project,
      place.note,
      asked,
      contextLimit(run.cost - searchCost(SEARCHES_MAX, model.price), model),
    );
    urls.learnNoted(context.urls);
    for (const source of context.sources) urls.learnNoted(source.urls);
    await this.remember(context.sources.map((source) => source.id));
    this.conversation = new Talk({
      model,
      system: SYSTEM,
      prompt: buildPrompt(context, new Date()),
      tools: TOOLS,
      ...webFor(model, TIME_ZONE),
      limit: run.cost,
      turnsMax: TURNS_MAX,
      signal: this.abort.signal,
      onText: (text) => this.append(text),
      onFound: (found) => {
        urls.learn(found);
        // 調べる前に何か書いていたら、続きは次の行から。
        if (this.text) this.append('\n');
      },
      onCited: (source) => urls.cite(source),
      runTool: async (call) => {
        if (call.name === ALLOW_URL.name) return urls.allow(textOf(call.input, 'url', 2_000));
        const { text, read, urls: noted = [] } = await readWithTool(db, place.project, call);
        urls.learnNoted(noted);
        if (read && read !== place.note.id) await this.remember([read]);
        return text;
      },
    });
    return this.conversation.run();
  }

  /** エージェントとして働く。返事は、書いてよいと確かめ終わった行から順に見せる（agent-reply.ts）。 */
  private async workAs(agent: NoteSummary): Promise<ReplyProblem | null> {
    const { db, model, run, participant, place } = this;
    if (run.userId) await indexOwnEdits(db, place.project.id, run.userId);
    const work = await prepareAgent({
      db,
      model,
      run,
      project: place.project,
      note: agent,
      about: {
        reason: 'asked',
        note: place.note,
        asked: readAsked(participant.state(), run.question, run.id),
      },
      findPicture: this.findPicture,
      signal: this.abort.signal,
      urls: this.urls,
      remember: (noteIds) => this.remember(noteIds),
      onReply: (text) => this.append(text),
    });
    if (!work) {
      this.isStopped = true;
      return null;
    }
    this.conversation = work.talk;
    const problem = await work.run();
    this.summary = summaryOf(this.text);
    return problem;
  }

  private async remember(noteIds: readonly string[]): Promise<void> {
    const before = this.reads.size;
    for (const id of noteIds) this.reads.add(id);
    if (this.reads.size > before) await recordReads(this.db, this.run, [...this.reads]);
  }

  // ---- 本文へ書く ----

  private append(text: string): void {
    this.text += text;
    this.pending.push(text);
  }

  /** 届き終えたあとも、残りを同じ調子で書き終えるまで待つ。止められたら、待たない。 */
  private async showAll(): Promise<void> {
    while (!this.pending.isEmpty && !this.abort.signal.aborted) await sleep(WRITE_INTERVAL_MS);
  }

  /** 前の書き込みが終わっていなければ、次の回にまとめる。 */
  private tick(): void {
    const isDue = !this.pending.isEmpty || Date.now() - this.checkedAt >= CHECK_INTERVAL_MS;
    if (!isDue || this.isWorking || this.abort.signal.aborted) return;
    this.isWorking = true;
    this.work = this.step()
      .catch((error: unknown) => {
        this.failure ??= error;
        this.abort.abort(error);
      })
      .finally(() => {
        this.isWorking = false;
      });
  }

  private async step(): Promise<void> {
    const { participant } = this;
    if (Date.now() - this.checkedAt >= CHECK_INTERVAL_MS) {
      this.checkedAt = Date.now();
      const { stopRequested } = await renewRun(this.db, this.run.id);
      if (stopRequested) return this.stop();
    }
    const text = this.pending.take();
    await participant.sync(async (writer) => {
      if (writer.isRemoved()) this.stop();
      else if (text) await writer.write(text);
    });
    if (text || Date.now() - this.appearedAt >= APPEAR_INTERVAL_MS) {
      this.appearedAt = Date.now();
      await participant.appear();
    }
  }

  private stop(): void {
    this.isStopped = true;
    this.abort.abort();
  }
}
