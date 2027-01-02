import type { Allowance } from '@brainoid/shared-server';

/**
 * 1人や少数の相手に、サービスを止められたり、費用を膨らまされたりしないための上限。
 * ふつうに使っていて届くものは、1つもないようにする。
 */
export interface Limits {
  /** ログインする前の相手に、1つの回線あたり送ってよい量（KB）。小さな返事も、SMALLEST_KBとして数える。 */
  visitor: Allowance;
  /** 招待のない人が登録できる数。1つの回線あたり。だれでも登録できるときだけ使う。 */
  signup: Allowance;
  /** 間違ったクーポンのコードを試せる数。1つの回線あたり。 */
  guess: Allowance;
  /** 1人が呼べる回数。 */
  request: Allowance;
  /** 1人が行える、行が増えたり、ほかのノートまで書き換えたりする操作。重さはhttp/app.tsで決める。 */
  change: Allowance;
  /** 1人が同時に進められる数と、順番を待てる数。 */
  requestsAtOnce: number;
  requestsWaiting: number;
  /** 1人のために、1台のサーバーが本文を読み書きできる時間（ミリ秒）。1台を全員で使うので、独り占めさせない。 */
  work: Allowance;

  /** 同期サーバーに、1つの回線からつなげる回数。 */
  connect: Allowance;
  /** 1つの回線からの、まだ誰だかわからない接続の数。 */
  openingAtOnce: number;
  /** 1人が同時に開いていられる画面の数。 */
  connectionsPerPerson: number;
  /** 同期サーバーが、1人に送ってよい量（KB）。 */
  syncTraffic: Allowance;

  /** 1人が1日に書ける量。更新、履歴、取り込みを合わせて数える。 */
  dailyBytes: number;
}

const MINUTE = 60;
const MB = 1024;

export const LIMITS: Limits = {
  // 画面を初めて開くと、600KBほどになる。
  visitor: { burst: 60 * MB, perSecond: 100 },
  signup: { burst: 50, perSecond: 1 / (5 * MINUTE) },
  guess: { burst: 20, perSecond: 1 / MINUTE },
  request: { burst: 600, perSecond: 10 },
  change: { burst: 300, perSecond: 0.5 },
  requestsAtOnce: 4,
  requestsWaiting: 40,
  // いちばん大きなノートを読むのに、2秒ほどかかる。
  work: { burst: 20_000, perSecond: 100 },

  // 同期サーバーが入れ替わると、同じ職場や学校の全員が、一度につなぎ直す。
  connect: { burst: 300, perSecond: 5 },
  openingAtOnce: 50,
  connectionsPerPerson: 50,
  syncTraffic: { burst: 200 * MB, perSecond: 100 },

  dailyBytes: 300 * 1024 * 1024,
};

/** ログインする前の相手への返事を、最低でもこれだけ送ったとみなす。小さな返事でも、呼ばれるたびに費用がかかる。 */
export const SMALLEST_KB = 10;

/** すべての上限を、同じ倍率で変える。 */
export function scaleLimits(limits: Limits, scale: number): Limits {
  const entries = Object.entries(limits).map(([name, limit]: [string, number | Allowance]) => [
    name,
    typeof limit === 'number'
      ? limit * scale
      : { burst: limit.burst * scale, perSecond: limit.perSecond * scale },
  ]);
  return Object.fromEntries(entries) as Limits;
}
