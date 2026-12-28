import type { ReplyProblem } from '@brainoid/contract';
import { readAsked } from '@brainoid/document/server';
import type { Database } from '../db/client.ts';
import { log } from '../log.ts';
import { indexOwnEdits, indexPage } from '../pages/indexing.ts';
import { contextLimit, gatherContext } from './context.ts';
import { type Model, ModelError } from './model.ts';
import { PageParticipant } from './participant.ts';
import { NO_USAGE } from './pricing.ts';
import { buildPrompt, SYSTEM, TOOLS } from './prompt.ts';
import { type Run, type RunResult, recordReads, renewRun, TooLong } from './runs.ts';
import { Talk } from './talk.ts';
import { readWithTool } from './tools.ts';
import type { Place } from './work.ts';

/** 届いた文字を、本文に書き足す間隔。 */
const WRITE_INTERVAL_MS = 300;
/** 書くものがなくても、消されていないか、止められていないかを見る間隔。 */
const CHECK_INTERVAL_MS = 1_000;
/** 考えている間も、ここにいると知らせ続ける間隔。 */
const APPEAR_INTERVAL_MS = 20_000;
/** 返事1つにかけてよい時間。 */
const TIME_LIMIT_MS = 5 * 60_000;
const TURNS_MAX = 6;
/** 質問1つに返事を書く。思わぬ失敗は例外になり、列がもう一度渡してくる。 */
export async function answer(
  db: Database,
  model: Model,
  run: Run,
  place: Place,
): Promise<RunResult> {
  const participant = await PageParticipant.join(db, run.pageId, run.id);
  try {
    return await new Answering(db, model, run, place, participant).complete();
  } finally {
    await participant.leave().catch((err: unknown) => log.warn({ err }, '退出を知らせられません'));
    await indexPage(db, run.pageId).catch((err: unknown) =>
      log.error({ err, pageId: run.pageId }, '一覧やリンクに反映できませんでした'),
    );
  }
}

class Answering {
  private readonly db: Database;
  private readonly model: Model;
  private readonly run: Run;
  private readonly place: Place;
  private readonly participant: PageParticipant;
  private readonly abort = new AbortController();
  private pending = '';
  private isStopped = false;
  private failure: unknown = null;
  private work: Promise<void> = Promise.resolve();
  private isWorking = false;
  private checkedAt = 0;
  private appearedAt = Date.now();
  private conversation: Talk | null = null;
  private readonly reads = new Set<string>();

  constructor(db: Database, model: Model, run: Run, place: Place, participant: PageParticipant) {
    this.db = db;
    this.model = model;
    this.run = run;
    this.place = place;
    this.participant = participant;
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
    await participant.appear();

    const ticking = setInterval(() => this.tick(), WRITE_INTERVAL_MS);
    const timeout = setTimeout(() => this.abort.abort(new TooLong()), TIME_LIMIT_MS);
    let problem: ReplyProblem | null = null;
    try {
      problem = await this.talk();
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

    let isEmpty = false;
    await participant.sync(async (writer) => {
      if (writer.isRemoved()) this.isStopped = true;
      else {
        await writer.write(this.takePending());
        await writer.end();
        isEmpty = !writer.hasStarted();
        if (isEmpty) await writer.withdraw();
      }
    });
    // 何も書かずに終わったら、うまくいったことにはしない。
    if (isEmpty && !this.isStopped) problem ??= 'busy';
    return {
      status: this.isStopped ? 'stopped' : problem ? 'failed' : 'done',
      problem: this.isStopped ? null : problem,
      usage: this.conversation?.total() ?? NO_USAGE,
      cost: this.conversation?.cost() ?? 0,
    };
  }

  // ---- AIとのやり取り ----

  private async talk(): Promise<ReplyProblem | null> {
    const { db, model, place, participant, run } = this;
    // 聞いた人が直前に書いたことも、検索と一覧に入れてから読む。
    if (run.userId) await indexOwnEdits(db, place.project.id, run.userId);
    const asked = readAsked(participant.state(), run.question, run.id);
    const context = await gatherContext(
      db,
      place.project,
      place.page,
      asked,
      contextLimit(run.cost, model),
    );
    await this.remember(context.sources.map((source) => source.id));
    this.conversation = new Talk({
      model,
      system: SYSTEM,
      prompt: buildPrompt(context, new Date()),
      tools: TOOLS,
      limit: run.cost,
      turnsMax: TURNS_MAX,
      signal: this.abort.signal,
      onText: (text) => {
        this.pending += text;
      },
      runTool: async (call) => {
        const { text, read } = await readWithTool(db, place.project, call);
        if (read && read !== place.page.id) await this.remember([read]);
        return text;
      },
    });
    return this.conversation.run();
  }

  private async remember(pageIds: readonly string[]): Promise<void> {
    const before = this.reads.size;
    for (const id of pageIds) this.reads.add(id);
    if (this.reads.size > before) await recordReads(this.db, this.run, [...this.reads]);
  }

  // ---- 本文へ書く ----

  private takePending(): string {
    const text = this.pending;
    this.pending = '';
    return text;
  }

  /** 前の書き込みが終わっていなければ、次の回にまとめる。 */
  private tick(): void {
    const isDue = this.pending || Date.now() - this.checkedAt >= CHECK_INTERVAL_MS;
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
    const text = this.takePending();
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
