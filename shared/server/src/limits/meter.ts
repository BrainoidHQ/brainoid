/** 使うと減り、時間とともに戻る量。 */
export interface Allowance {
  /** 続けて使える量。使わずにいれば、ここまで戻る。 */
  burst: number;
  /** 1秒ごとに戻る量。 */
  perSecond: number;
}

/** これより多くの相手は覚えない。相手を次々に変えられても、メモリを使い切らないようにする。 */
const KEYS_MAX = 20_000;

/**
 * 相手ごとに、どれだけ使ったかを数える。数はこのサーバーの中にだけあり、止まると忘れる。
 * サーバーが何台かあれば、合わせて台数の分まで使える。
 */
export class Meter {
  private readonly allowance: Allowance;
  private readonly used = new Map<string, { amount: number; at: number }>();

  constructor(allowance: Allowance) {
    this.allowance = allowance;
  }

  /** 残っていれば使い、0を返す。足りなければ、使わずに、待つ時間（ミリ秒）を返す。 */
  take(key: string, amount = 1): number {
    const wait = this.waitFor(key, amount);
    if (wait === 0) this.spend(key, amount);
    return wait;
  }

  /** 残りが足りなくても使う。あとから量がわかるものに使う。 */
  spend(key: string, amount: number): void {
    const total = this.usedBy(key) + amount;
    // 入れ直して、しばらく来ていない相手が、先に並ぶようにする。
    this.used.delete(key);
    this.used.set(key, { amount: total, at: Date.now() });
    if (this.used.size > KEYS_MAX) this.forgetSome();
  }

  /** この量を使えるようになるまでの時間（ミリ秒）。いま使えるなら0。 */
  waitFor(key: string, amount = 0): number {
    const { burst, perSecond } = this.allowance;
    // 一度に使える量より大きなものは、使い切っていないときに、1つだけ通す。
    const over = this.usedBy(key) + Math.min(amount, burst) - burst;
    return over > 0 ? Math.ceil((over / perSecond) * 1000) : 0;
  }

  private usedBy(key: string): number {
    const entry = this.used.get(key);
    if (!entry) return 0;
    const back = ((Date.now() - entry.at) / 1000) * this.allowance.perSecond;
    return Math.max(0, entry.amount - back);
  }

  /** もう全部戻った相手を忘れる。それでも多ければ、来ていない順に忘れる。 */
  private forgetSome(): void {
    for (const key of this.used.keys()) if (this.usedBy(key) === 0) this.used.delete(key);
    // ぎりぎりまで残すと、来るたびに全部を調べ直すことになる。
    for (const key of this.used.keys()) {
      if (this.used.size <= KEYS_MAX * 0.9) break;
      this.used.delete(key);
    }
  }
}

type Leave = () => void;

/** 相手ごとに、同時に進める数を決め、残りは順番に待ってもらう。 */
export class Turns {
  private readonly atOnce: number;
  private readonly waitingMax: number;
  private readonly lines = new Map<string, { running: number; waiting: (() => void)[] }>();

  constructor(atOnce: number, waitingMax = 0) {
    this.atOnce = atOnce;
    this.waitingMax = waitingMax;
  }

  /** 番が来たら進む。終わったら、返したものを必ず呼ぶこと。待っている数が多すぎればnull。 */
  enter(key: string): Promise<Leave> | null {
    const leave = this.tryEnter(key);
    if (leave) return Promise.resolve(leave);
    const line = this.lines.get(key);
    if (!line || line.waiting.length >= this.waitingMax) return null;
    return new Promise((resolve) => line.waiting.push(() => resolve(this.leaveOnce(key))));
  }

  /** 空いていれば進む。空いていなければ、待たずにnull。 */
  tryEnter(key: string): Leave | null {
    const line = this.lines.get(key) ?? { running: 0, waiting: [] };
    if (line.running >= this.atOnce) return null;
    line.running++;
    this.lines.set(key, line);
    return this.leaveOnce(key);
  }

  private leaveOnce(key: string): Leave {
    let left = false;
    return () => {
      const line = this.lines.get(key);
      if (left || !line) return;
      left = true;
      const next = line.waiting.shift();
      if (next) next();
      else if (--line.running === 0) this.lines.delete(key);
    };
  }
}
