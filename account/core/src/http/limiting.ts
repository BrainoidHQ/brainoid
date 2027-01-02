import type { Context, MiddlewareHandler } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { Administration } from '../auth/users.ts';
import type { Database } from '../db/client.ts';
import type { ServerEnv } from '../env.ts';
import { type Limits, SMALLEST_KB } from '../limits/limits.ts';
import { Meter, Turns } from '../limits/meter.ts';
import { Refusals } from '../limits/refusals.ts';
import { visitorFrom } from '../limits/visitor.ts';
import { workingFor } from '../limits/work.ts';
import { writtenToday } from '../limits/writing.ts';
import type { AppEnv } from './app.ts';
import { AppError } from './errors.ts';

const HOUR_MS = 60 * 60 * 1000;
/** 取り込みは、本文を丸ごとメモリに載せる。1台で同時に進めるのは1つだけにする。 */
const IMPORT_WAIT_MS = 3_000;
/** 画像の多い書き出しは、Cloud Runが打ち切る15分まで続く。送り終えた合図が来なくても、この時間で終わったとみなす。 */
const EXPORT_LIMIT_MS = 15 * 60_000;

/** 短い間に多くのことをした相手に、いつ試せばよいかを伝える。 */
function tooMany(waitMs: number): AppError {
  const minutes = Math.ceil(waitMs / 60_000);
  const wait = minutes <= 1 ? '少し' : `${minutes}分ほど`;
  return new AppError(
    'too_many_requests',
    `短時間に多くの操作がありました。${wait}待ってから、もう一度試してください`,
    waitMs,
  );
}

/** APIの、相手ごとの上限。ログインした人は人ごとに、していない相手は回線ごとに数える。 */
export class HttpLimits {
  private readonly limits: Limits;
  private readonly ipHeader: string | undefined;
  private readonly visitors: Meter;
  private readonly signups: Meter;
  private readonly guesses: Meter;
  private readonly requests: Meter;
  private readonly changes: Meter;
  private readonly turns: Turns;
  private readonly work: Meter;
  private readonly exports = new Turns(1);
  private readonly imports = new Turns(1);
  private readonly refusals: Refusals;

  constructor(
    db: Database,
    limits: Limits,
    env: Administration & Pick<ServerEnv, 'CLIENT_IP_HEADER'>,
  ) {
    this.limits = limits;
    this.ipHeader = env.CLIENT_IP_HEADER;
    this.refusals = new Refusals(db, env);
    this.visitors = new Meter(limits.visitor);
    this.signups = new Meter(limits.signup);
    this.guesses = new Meter(limits.guess);
    this.requests = new Meter(limits.request);
    this.changes = new Meter(limits.change);
    this.work = new Meter(limits.work);
    this.turns = new Turns(limits.requestsAtOnce, limits.requestsWaiting);
  }

  private visitorOf(c: Context): string | null {
    const header = this.ipHeader ? c.req.header(this.ipHeader) : undefined;
    return visitorFrom(header, c.env?.incoming?.socket?.remoteAddress);
  }

  private refuse(c: Context<AppEnv>, waitMs: number): AppError {
    const uid = c.get('identity')?.uid;
    this.refusals.add(uid ? { uid } : null);
    return tooMany(waitMs);
  }

  /** だれでも呼べるものに付ける。返した大きさに合わせて数える。 */
  readonly visiting: MiddlewareHandler<AppEnv> = createMiddleware<AppEnv>(async (c, next) => {
    const visitor = this.visitorOf(c);
    if (!visitor) return next();
    const wait = this.visitors.take(visitor, SMALLEST_KB);
    if (wait) throw this.refuse(c, wait);
    await next();
    const size = Number(c.res.headers.get('Content-Length') ?? 0) / 1024;
    if (size > SMALLEST_KB) this.visitors.spend(visitor, size - SMALLEST_KB);
  });

  /** 本人確認に失敗した相手は、だれでもない相手として数える。ログインした人は、同じ回線でも巻き込まない。 */
  countStranger(c: Context<AppEnv>): void {
    const visitor = this.visitorOf(c);
    const wait = visitor ? this.visitors.take(visitor, SMALLEST_KB) : 0;
    if (wait) throw this.refuse(c, wait);
  }

  /** 招待もクーポンもない人が、登録する前に呼ぶ。 */
  countSignup(c: Context<AppEnv>): void {
    const visitor = this.visitorOf(c);
    const wait = visitor ? this.signups.take(visitor) : 0;
    if (wait) throw this.refuse(c, wait);
  }

  /** クーポンのコードを確かめる操作に付ける。違うコードを続けて打ち込む相手には、待ってもらう。 */
  readonly guessing: MiddlewareHandler<AppEnv> = createMiddleware<AppEnv>(async (c, next) => {
    const visitor = this.visitorOf(c);
    if (!visitor) return next();
    const wait = this.guesses.waitFor(visitor, 1);
    if (wait) throw this.refuse(c, wait);
    await next();
    if (c.error instanceof AppError && c.error.code === 'coupon_invalid') {
      this.guesses.spend(visitor, 1);
    }
  });

  /** 本人確認のあとに通す。1人の操作が、ほかの人の分のデータベースの接続まで使い切らないようにする。 */
  inTurn(c: Context<AppEnv>, work: () => Promise<void>): Promise<void> {
    return this.takeTurn(c.get('identity').uid, (wait) => this.refuse(c, wait), work);
  }

  /**
   * 外部のAIが、この人の代わりに呼んだもの。本人の画面とは別に数えるので、
   * AIが続けて読んでも、本人の画面が待たされたり、利用が止まったりすることはない。働かせすぎていれば、読む前に断る。
   */
  async inOutsideTurn<T>(uid: string, work: () => Promise<T>): Promise<T> {
    const key = `outside ${uid}`;
    const refuse = (waitMs: number) => {
      this.refusals.add({ uid, outside: true });
      return tooMany(waitMs);
    };
    const wait = this.work.waitFor(key);
    if (wait) throw refuse(wait);
    return this.takeTurn(key, refuse, work);
  }

  private async takeTurn<T>(
    key: string,
    refuse: (waitMs: number) => AppError,
    work: () => Promise<T>,
  ): Promise<T> {
    const wait = this.requests.take(key);
    if (wait) throw refuse(wait);
    const leave = await this.turns.enter(key);
    if (!leave) throw refuse(1_000);
    try {
      return await workingFor((ms) => this.work.spend(key, ms), work);
    } finally {
      leave();
    }
  }

  /** 本文を長く読み書きしすぎて、休んでもらっている人か。 */
  isTired(uid: string): boolean {
    return this.work.waitFor(uid) > 0;
  }

  /** 本文を丸ごと読む操作に付ける。 */
  readonly reading: MiddlewareHandler<AppEnv> = createMiddleware<AppEnv>(async (c, next) => {
    const wait = this.work.waitFor(c.get('identity').uid);
    if (wait) throw this.refuse(c, wait);
    await next();
  });

  /** 行が増えたり、ほかのノートまで書き換えたりする操作に付ける。 */
  changing(weight: number): MiddlewareHandler<AppEnv> {
    return createMiddleware<AppEnv>(async (c, next) => {
      const { uid } = c.get('identity');
      const wait = this.work.waitFor(uid) || this.changes.take(uid, weight);
      if (wait) throw this.refuse(c, wait);
      await next();
    });
  }

  /** 本文を増やす操作に付ける。 */
  writing(db: Database): MiddlewareHandler<AppEnv> {
    return createMiddleware<AppEnv>(async (c, next) => {
      await this.requireRoom(db, c.get('user'));
      await next();
    });
  }

  /** 今日書ける量が、まだ残っているか。 */
  async requireRoom(db: Database, { id, authUid }: { id: string; authUid: string }): Promise<void> {
    if ((await writtenToday(db, id)) < this.limits.dailyBytes) return;
    this.refusals.add({ uid: authUid });
    throw new AppError(
      'too_many_requests',
      '今日書き込める量の上限に達しました。明日になると、再び書き込めます',
      HOUR_MS,
    );
  }

  /** まとめて取り込む操作に付ける。 */
  readonly importing: MiddlewareHandler<AppEnv> = createMiddleware<AppEnv>(async (_c, next) => {
    const leave = this.imports.tryEnter('');
    if (!leave) throw tooMany(IMPORT_WAIT_MS);
    try {
      await next();
    } finally {
      leave();
    }
  });

  /** 書き出しを1つ始める。送り終えるか、相手が切ったら、返したものを呼ぶ。 */
  startExport(uid: string): () => void {
    const leave = this.exports.tryEnter(uid);
    if (leave) {
      setTimeout(leave, EXPORT_LIMIT_MS).unref();
      return leave;
    }
    throw new AppError(
      'too_many_requests',
      '実行中の書き出しが終わってから、もう一度試してください',
      IMPORT_WAIT_MS,
    );
  }
}
