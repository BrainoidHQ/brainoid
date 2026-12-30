interface Opened {
  /** 本文を手放す。使っている途中なら、終わってからでよい。 */
  putDown(): void;
}

/** メモリに載せておく本文の大きさ。メモリの上では、細かい行の多い本文で、この40倍ほどになる。 */
const SHELF_BYTES = 8 * 1024 * 1024;

/**
 * メモリに載せている本文。大きなノートをいくつも開かれてもメモリが足りるように、
 * 合わせた大きさが上限を超えたら、しばらく使っていないものから手放す。次に使うときに読み直せばよい。
 */
export class Shelf {
  private readonly max: number;
  /** 使った順に並ぶ。 */
  private readonly sizes = new Map<Opened, number>();
  private total = 0;

  constructor(max = SHELF_BYTES) {
    this.max = max;
  }

  /** 読み込んだときと、使うたびに呼ぶ。 */
  keep(opened: Opened, bytes: number): void {
    this.remove(opened);
    this.sizes.set(opened, bytes);
    this.total += bytes;
    for (const oldest of this.sizes.keys()) {
      if (this.total <= this.max || oldest === opened) return;
      this.remove(oldest);
      oldest.putDown();
    }
  }

  remove(opened: Opened): void {
    this.total -= this.sizes.get(opened) ?? 0;
    this.sizes.delete(opened);
  }
}
