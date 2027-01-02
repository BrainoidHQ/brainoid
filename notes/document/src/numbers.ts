/** 番号を数えるのに要るところ。番号付きの行でなければ、startはnull。 */
export interface Countable {
  indent: number;
  start: number | null;
}

/**
 * 番号付きリストの、行ごとの番号。番号付きの行でなければnull。
 * 同じ深さで続く行を、1つの並びとして数える。間に、もっと深い行があってもよい。
 */
export function countNumbers(lines: readonly Countable[]): (number | null)[] {
  /** 深さごとの、いまの並びの最後の番号。 */
  const last: number[] = [];
  return lines.map(({ indent, start }) => {
    last.length = Math.min(last.length, indent + 1);
    if (start === null) {
      delete last[indent];
      return null;
    }
    const before = last[indent];
    const number = before === undefined ? start : before + 1;
    last[indent] = number;
    return number;
  });
}
