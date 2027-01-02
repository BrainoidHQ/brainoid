import { $createHeadingNode, $isHeadingNode } from '@lexical/rich-text';
import {
  $createParagraphNode,
  $createTextNode,
  $isTextNode,
  type ElementNode,
  type TextNode,
} from 'lexical';
import {
  $createCodeLineNode,
  $createDividerLineNode,
  $createNumberLineNode,
  $createQuoteLineNode,
  $createTableCellNode,
  $createTableRowNode,
  $createTaskLineNode,
  $isCodeLineNode,
  $isDividerLineNode,
  $isNumberLineNode,
  $isQuoteLineNode,
  $isTableRowNode,
  $isTaskLineNode,
  type Align,
  MAX_INDENT,
  type TableRowNode,
} from './nodes.ts';
import { countNumbers } from './numbers.ts';
import { $leaves, $lines } from './positions.ts';
import { $syncReferences, maskText } from './reference-sync.ts';
import { scanReferences } from './references.ts';
import { trimEndOf } from './trim.ts';

/** 本文を、エディタから切り離して扱うための形。Markdown、取り込み、索引はこれを使う。 */

export const FORMATS = ['bold', 'italic', 'strikethrough', 'code'] as const;
export type Format = (typeof FORMATS)[number];

export interface Span {
  text: string;
  formats: readonly Format[];
}

export type HeadingLevel = 1 | 2 | 3;

export type Line = { indent: number; spans: Span[] } & (
  | { kind: 'text' }
  | { kind: 'quote' }
  | { kind: 'heading'; level: HeadingLevel }
  | { kind: 'code'; language: string }
  | { kind: 'task'; isDone: boolean }
  /** startは、その行の番号。前の行から数えられるときは、書いてある番号と違ってもよい（numbers.ts）。 */
  | { kind: 'number'; start: number }
  | { kind: 'divider' }
  /**
   * 表の1行。続いた行が、1つの表になる。セルの文字は、CELL_BREAKで区切ってspansに入れる。
   * alignsは、セルと同じ数だけある。
   */
  | { kind: 'row'; aligns: readonly Align[] }
);

export type RowLine = Line & { kind: 'row' };

/** 表のセルの区切り。セルの中には、この文字を入れない。 */
export const CELL_BREAK = '\t';

export const lineText = (line: Line) => line.spans.map((span) => span.text).join('');

export const textLine = (text: string, indent = 0): Line => ({
  kind: 'text',
  indent,
  spans: text ? [{ text, formats: [] }] : [],
});

/**
 * 1つの本文の中で、列の数をそろえる表のセルの上限。
 * 1行だけが長い表をそろえると、本文の大きさからは思いもよらない数の、空のセルができる。
 * これだけのセルがあると、空でも、1つのノートに保存できる大きさを超える。
 */
export const TABLE_CELLS_MAX = 10_000;

/**
 * 前後の行と合わせて決まることを、行の1つずつに書き込む。
 * 番号は、並びから数えたものにする。表の行は、列の数、寄せ方、字下げを、見出しの行に合わせる。
 * 大きすぎる表は、見出しだけを、いちばん長い行に合わせる。ほかの行は、列が足りないまま残す。
 */
export function arrangeLines(lines: readonly Line[]): Line[] {
  const numbers = countNumbers(
    lines.map((line) => ({ ...line, start: line.kind === 'number' ? line.start : null })),
  );
  const arranged: Line[] = [];
  let cells = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as Line;
    if (line.kind === 'row') {
      const rows = takeWhile(lines, i, (next) => next.kind === 'row') as RowLine[];
      const width = rows.reduce((most, row) => Math.max(most, row.aligns.length), 0);
      const isSmall = cells + rows.length * width <= TABLE_CELLS_MAX;
      if (isSmall) cells += rows.length * width;
      for (const [index, row] of rows.entries()) {
        arranged.push(fillRow(row, isSmall || index === 0 ? width : row.aligns.length, line));
      }
      i += rows.length - 1;
    } else {
      arranged.push(line.kind === 'number' ? { ...line, start: numbers[i] ?? line.start } : line);
    }
  }
  return arranged;
}

export function takeWhile(
  lines: readonly Line[],
  from: number,
  isPart: (line: Line) => boolean,
): Line[] {
  let to = from;
  while (to < lines.length && isPart(lines[to] as Line)) to++;
  return lines.slice(from, to);
}

/** 表の行を、セルごとに分ける。 */
export function splitCells(spans: readonly Span[]): Span[][] {
  const cells: Span[][] = [[]];
  for (const { text, formats } of spans) {
    for (const [index, part] of text.split(CELL_BREAK).entries()) {
      if (index > 0) cells.push([]);
      if (part) cells.at(-1)?.push({ text: part, formats });
    }
  }
  return cells;
}

/** 行の文字を書き換える。表の行なら、セルを1つずつ書き換えて、隣のセルと混ざらないようにする。 */
export const mapSpans = (line: Line, change: (spans: readonly Span[]) => readonly Span[]): Line =>
  line.kind === 'row'
    ? rowLine(splitCells(line.spans).map(change), line.aligns, line.indent)
    : { ...line, spans: [...change(line.spans)] };

export function rowLine(
  cells: readonly (readonly Span[])[],
  aligns: readonly Align[] = [],
  indent = 0,
): RowLine {
  const plain = cells.map((spans) =>
    spans.map((span) => ({ ...span, text: span.text.replace(/[\t\n]/g, ' ') })),
  );
  return {
    kind: 'row',
    indent,
    aligns: cells.map((_, index) => aligns[index] ?? 'none'),
    spans: joinSpans(
      plain.flatMap((spans, index) => [
        ...(index > 0 ? [{ text: CELL_BREAK, formats: [] }] : []),
        ...trimCell(spans),
      ]),
    ),
  };
}

/** セルの端の空白は、Markdownでは区切りの一部になるので、残さない。コードの中の空白は、文字として残す。 */
function trimCell(source: readonly Span[]): Span[] {
  const spans = [...joinSpans(source)];
  const trim = (at: 0 | -1, cut: (text: string) => string) => {
    for (let span = spans.at(at); span && !span.formats.includes('code'); span = spans.at(at)) {
      const text = cut(span.text);
      spans.splice(at, 1, ...(text ? [{ ...span, text }] : []));
      if (text) return;
    }
  };
  trim(0, (text) => text.replace(/^ +/, ''));
  trim(-1, (text) => trimEndOf(text, ' '));
  return spans;
}

/** 列が足りない行に、空のセルを足す。 */
export function fillRow(row: RowLine, width: number, { aligns, indent } = row): RowLine {
  const missing = Array.from({ length: width - row.aligns.length }, () => []);
  return rowLine([...splitCells(row.spans), ...missing], aligns, indent);
}

/** 何行かの文字を、空白でつないで、1行にする。 */
export const joinLines = (lines: readonly Line[]): Span[] =>
  lines.flatMap((line, index) => [
    ...(index > 0 ? [{ text: ' ', formats: [] }] : []),
    ...line.spans.map((span) => ({ ...span, text: span.text.replaceAll(CELL_BREAK, ' ') })),
  ]);

/** 隣り合う同じ書式をまとめ、空の部分を落とす。 */
export function joinSpans(spans: readonly Span[]): Span[] {
  const joined: Span[] = [];
  for (const span of spans) {
    if (!span.text) continue;
    const last = joined.at(-1);
    if (last && sameFormats(last, span)) {
      joined[joined.length - 1] = { ...last, text: last.text + span.text };
    } else {
      joined.push({ text: span.text, formats: FORMATS.filter((f) => span.formats.includes(f)) });
    }
  }
  return joined;
}

/** 行の文字の一部を、ほかの文字に置き換える。書式は、置き換えたところの先頭に合わせる。 */
export function replaceText(
  spans: readonly Span[],
  { start, end }: { start: number; end: number },
  text: string,
): Span[] {
  let at = 0;
  return joinSpans(
    spans.flatMap((span): Span[] => {
      const from = at;
      at += span.text.length;
      const before = span.text.slice(0, Math.max(0, start - from));
      const after = span.text.slice(Math.max(0, end - from));
      const isFirst = from <= start && start < at;
      return [{ ...span, text: `${before}${isFirst ? text : ''}${after}` }];
    }),
  );
}

const sameFormats = (a: Span, b: Span) =>
  FORMATS.every((f) => a.formats.includes(f) === b.formats.includes(f));

/**
 * 画面では違いが見えず、Markdownでは書き分けられない書式をそろえる。
 * - 1つの参照の中で分かれた書式は、先頭の文字の書式にする
 * - 書式の端にある空白は、書式の外に出す（`** 太い**` は太字にならないため）
 */
export function normalizeSpans(spans: readonly Span[]): Span[] {
  const text = spans.map((s) => s.text).join('');
  const formats = spans.flatMap((s) => Array.from({ length: s.text.length }, () => s.formats));
  const isCode = (index: number) => formats[index]?.includes('code') ?? false;

  const masked = spans.map((s) => maskText(s.text, s.formats.includes('code'))).join('');
  for (const { start, end } of scanReferences(masked)) {
    formats.fill(formats[start] ?? [], start, end);
  }
  for (const format of FORMATS) {
    if (format === 'code') continue;
    const has = (index: number) => formats[index]?.includes(format) ?? false;
    const drop = (from: number, step: 1 | -1) => {
      for (let i = from; has(i) && !isCode(i) && /\s/.test(text[i] ?? ''); i += step) {
        formats[i] = (formats[i] ?? []).filter((other) => other !== format);
      }
    };
    for (let i = 0; i < text.length; i++) if (!has(i - 1)) drop(i, 1);
    for (let i = text.length - 1; i >= 0; i--) if (!has(i + 1)) drop(i, -1);
  }
  return joinSpans(formats.map((own, index) => ({ text: text[index] ?? '', formats: own })));
}

export const $readLines = (): Line[] => arrangeLines($lines().map((line) => $readLine(line)));

/** 行の一部だけを読むこともできる。選んだ範囲をコピーするときに使う。表のセルは、ふつうの行として読む。 */
export function $readLine(line: ElementNode, from = 0, to = Number.POSITIVE_INFINITY): Line {
  if ($isTableRowNode(line)) return $readRow(line);
  const spans = normalizeSpans(
    $leaves(line).map(({ node, start }) => ({
      text: node.getTextContent().slice(Math.max(0, from - start), Math.max(0, to - start)),
      formats: $isTextNode(node) ? FORMATS.filter((format) => node.hasFormat(format)) : [],
    })),
  );
  const indent = line.getIndent();
  if ($isHeadingNode(line)) {
    const level = Math.min(3, Number(line.getTag().slice(1))) as HeadingLevel;
    return { kind: 'heading', level, indent, spans };
  }
  if ($isCodeLineNode(line)) {
    return { kind: 'code', language: line.getLanguage(), indent, spans };
  }
  if ($isQuoteLineNode(line)) return { kind: 'quote', indent, spans };
  // 一覧の行は、いつも1段目から始まる。
  const depth = Math.max(1, indent);
  if ($isTaskLineNode(line)) return { kind: 'task', isDone: line.isDone(), indent: depth, spans };
  if ($isNumberLineNode(line)) {
    return { kind: 'number', start: line.getStart(), indent: depth, spans };
  }
  if ($isDividerLineNode(line) && !spans.length) return { kind: 'divider', indent: 0, spans };
  return { kind: 'text', indent, spans };
}

function $readRow(row: TableRowNode): RowLine {
  const cells = row.getCells();
  return rowLine(
    cells.map((cell) => $readLine(cell).spans),
    cells.map((cell) => cell.getAlign()),
    row.getDepth(),
  );
}

export function $createSpanNodes(spans: readonly Span[]): TextNode[] {
  return joinSpans(spans).map(({ text, formats }) => {
    const node = $createTextNode(text);
    for (const format of formats) node.toggleFormat(format);
    return node;
  });
}

export function $createLineNode(line: Line): ElementNode {
  if (line.kind === 'row') return $createRow(line);
  const node = $createEmptyLine(line);
  node.append(...$createSpanNodes(line.spans));
  node.setIndent(Math.min(MAX_INDENT, line.indent));
  $syncReferences(node);
  return node;
}

function $createEmptyLine(line: Exclude<Line, { kind: 'row' }>): ElementNode {
  switch (line.kind) {
    case 'heading':
      return $createHeadingNode(`h${line.level}`);
    case 'code':
      return $createCodeLineNode(line.language);
    case 'quote':
      return $createQuoteLineNode();
    case 'task':
      return $createTaskLineNode(line.isDone);
    case 'number':
      return $createNumberLineNode(line.start);
    case 'divider':
      return $createDividerLineNode();
    case 'text':
      return $createParagraphNode();
  }
}

function $createRow({ aligns, spans, indent }: RowLine): TableRowNode {
  const row = $createTableRowNode();
  for (const [index, own] of splitCells(spans).entries()) {
    const cell = $createTableCellNode(aligns[index], Math.min(MAX_INDENT, indent));
    row.append(cell.append(...$createSpanNodes(own)));
    $syncReferences(cell);
  }
  return row;
}
