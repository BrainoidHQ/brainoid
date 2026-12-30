/** 届いた文章を、この時間をかけて見せる。長くすると滑らかになり、そのぶん遅れて見える。 */
const SPREAD_MS = 700;

/**
 * まとまって届いた文章を、打っているように、少しずつ渡す。
 *
 * AIの短い返事は、1秒ほどの間に、いくつかのかたまりで届く。そのまま書くと、一度に全部が現れて見える。
 * 速さは、届くたびに、残りをSPREAD_MSで渡し終えるように決め直す。だから、どれだけ長くても遅れは増えない。
 */
export class Pacer {
  private pending = '';
  /** 1ミリ秒に渡す文字の数。 */
  private rate = 0;
  private takenAt = 0;

  get isEmpty(): boolean {
    return !this.pending;
  }

  push(text: string, now = Date.now()): void {
    if (!this.pending) this.takenAt = now;
    this.pending += text;
    this.rate = this.pending.length / SPREAD_MS;
  }

  /** 前に渡してから、いままでの間に見せる分。 */
  take(now = Date.now()): string {
    const length = Math.ceil(this.rate * (now - this.takenAt));
    this.takenAt = now;
    return this.cut(length);
  }

  takeAll(): string {
    return this.cut(this.pending.length);
  }

  private cut(length: number): string {
    const text = this.pending.slice(0, length);
    this.pending = this.pending.slice(length);
    return text;
  }
}
