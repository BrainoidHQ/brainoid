import type { Align } from './nodes.ts';
import { trimOf } from './trim.ts';

/**
 * Markdownを、行のまとまり（字下げ、囲んだコード、表、区切り線）として見る。
 * 行の中の書式は、markdown.ts で読む。
 */

export const isBlankRow = (row: string) => /^[ \t]*$/.test(row);

/** 区切り線。`---` のほか、`***` や `- - -` とも書かれる。 */
export const isDividerRow = (row: string) =>
  /^[ \t]*(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(row);

// ---- 字下げ ----

export interface SplitRow {
  /** 行頭の空白の幅。タブは2つ分に数える。 */
  columns: number;
  /** 「- 」や「1. 」。widthは、続きの文字が始まるまでの幅。startは、番号のときだけある。 */
  marker: { width: number; start?: number } | null;
  text: string;
}

/** 行頭の空白と、「- 」や「1. 」を切り離す。 */
export function splitIndent(row: string): SplitRow {
  const spaces = row.match(/^[ \t]*/)?.[0] ?? '';
  const columns = spaces.replace(/\t/g, '  ').length;
  const rest = row.slice(spaces.length);
  const [whole, symbol = '', number] = rest.match(/^([-*+]|(\d{1,9})[.)])(?: +|$)/) ?? [];
  if (whole === undefined) return { columns, marker: null, text: rest };
  const text = rest.slice(whole.length);
  // 記号のあとの空白が5つ以上なら、1つだけが記号の一部。
  const isWide = !text || whole.length > symbol.length + 4;
  const width = isWide ? symbol.length + 1 : whole.length;
  return { columns, marker: number ? { width, start: Number(number) } : { width }, text };
}

export function stripIndent(row: string, width: number): string {
  let removed = 0;
  let from = 0;
  while (removed < width && (row[from] === ' ' || row[from] === '\t')) {
    removed += row[from] === '\t' ? 2 : 1;
    from++;
  }
  return row.slice(from);
}

export const BULLET = '- ';

/**
 * 段の深さと、行頭の空白の幅の対応。下の段は、上の行の記号の幅だけ深く書く。
 * 「- 」の下なら空白2つ、「10. 」の下なら4つ。ほかの道具も、この幅で親子を見分ける。
 */
export class Nesting {
  /** 1段目から順に、その段でいちばん近い行の、記号の幅。 */
  private widths: number[] = [];

  /** この深さの行を書き始めるところ。 */
  columnOf(level: number): number {
    let column = 0;
    for (let above = 1; above < level; above++) column += this.widthOf(above);
    return column;
  }

  /** 行の深さ。 */
  levelOf({ columns, marker }: SplitRow): number {
    let level = marker ? 1 : 0;
    let column = 0;
    if (!marker) {
      for (; column < columns; level++) column += this.widthOf(level + 1);
      return level;
    }
    for (; columns >= column + this.widthOf(level); level++) column += this.widthOf(level);
    // 「1. 」の下に、空白2つで書いてあるものも、下の段として読む。
    return columns - column >= BULLET.length ? level + 1 : level;
  }

  /** 行を1つ読むか書くたびに呼ぶ。字下げのない行のあとは、上の段との関係が切れる。 */
  enter(level: number, width?: number): void {
    this.widths.length = Math.min(this.widths.length, level);
    if (level > 0 && width) this.widths[level - 1] = width;
  }

  private widthOf(level: number): number {
    return this.widths[level - 1] ?? BULLET.length;
  }
}

// ---- 囲んだコード ----

// 記号と空白は、続くだけ読んでから戻らない。戻ると、長い行で時間がかかる。
export const FENCE = /^(`{3,}(?!`)|~{3,}(?!~))\s*(?!\s)([^`]*)$/;

/** 囲んだコードを閉じる行。開いた記号と同じか、それより長い。 */
export const closingFence = (mark: string) => new RegExp(`^\\s*${mark[0]}{${mark.length},}\\s*$`);

// ---- 表 ----

export interface TableHead {
  aligns: Align[];
  /** 行の端にも | がある書き方か。 */
  hasEdge: boolean;
}

const RULES: Record<Align, string> = {
  none: '---',
  left: ':---',
  center: ':---:',
  right: '---:',
};

const hasPipe = (row: string) => /^(?:[^\\|]|\\.)*\|/.test(row);

const trimCell = (text: string) => trimOf(text, ' \t');

/** 「--- | ---」のように、見出しの下に引く線に見える行。 */
export const isTableRule = (row: string) =>
  trimCell(row)
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .every((cell) => /^:?-+:?$/.test(trimCell(cell)));

/** 次の行によっては、表の見出しになる行。 */
export function mayStartTable(row: string): boolean {
  const { marker, text } = splitIndent(row);
  return !marker && hasPipe(text) && !FENCE.test(text) && !/^(?:#{1,6}(?: |$)|>)/.test(text);
}

/** 見出しの行と、その下の線なら、列の決まりを返す。表の始まりでなければnull。 */
export function readTableHead(header: string, rule: string | undefined): TableHead | null {
  if (rule === undefined || !mayStartTable(header)) return null;
  if (!isTableRule(rule) || !hasPipe(rule) || splitIndent(rule).marker) return null;
  const rules = splitCellTexts(rule);
  if (rules.length !== splitCellTexts(header).length) return null;
  return {
    hasEdge: /^[ \t]*\|/.test(header),
    aligns: rules.map((text) => {
      const isRight = text.endsWith(':');
      if (text.startsWith(':')) return isRight ? 'center' : 'left';
      return isRight ? 'right' : 'none';
    }),
  };
}

export const isTableBody = (row: string, { hasEdge }: TableHead) =>
  hasEdge ? /^[ \t]*\|/.test(row) : mayStartTable(row);

/** 行を、セルごとのMarkdownに分ける。セルの中の \| は、| に戻す。 */
export function splitCellTexts(row: string): string[] {
  const text = trimCell(row).replace(/^\|/, '');
  const cells = [''];
  for (const [part] of text.matchAll(/\\[\s\S]|[^\\|]+|[\s\S]/g)) {
    if (part === '|') cells.push('');
    else cells[cells.length - 1] += part === '\\|' ? '|' : part;
  }
  if (cells.length > 1 && !cells.at(-1)) cells.pop();
  return cells.map(trimCell);
}

/** 見出しの行にない列は、ほかの道具では捨てられてしまう。見出しは、いちばん長い行にそろえて渡す。 */
export function formatTable(rows: readonly string[][], aligns: readonly Align[]): string[] {
  const [header, ...body] = rows.map(
    (row) => `|${row.map((cell) => (cell ? ` ${cell} ` : ' ')).join('|')}|`,
  );
  const rule = `| ${aligns.map((align) => RULES[align]).join(' | ')} |`;
  return [header ?? '', rule, ...body];
}
