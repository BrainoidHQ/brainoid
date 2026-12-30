import { $getNodeByKey, $isElementNode, type ElementNode, type NodeKey } from 'lexical';
import {
  $createLineNode,
  $readLine,
  joinLines,
  type Line,
  lineText,
  type RowLine,
  type Span,
  splitCells,
} from './lines.ts';
import { formatMarkdown, parseMarkdown } from './markdown.ts';
import {
  $createTableCellNode,
  $isCodeLineNode,
  $isTableCellNode,
  $isTableRowNode,
  $isTaskLineNode,
  MAX_INDENT,
  type TableRowNode,
} from './nodes.ts';
import {
  $blockOf,
  $deleteBetween,
  $getSelectedRange,
  $lineOf,
  $offsetOf,
  $placeCaret,
  $selectedLines,
} from './positions.ts';
import { $syncReferences } from './reference-sync.ts';
import { $endOfLine, $keepApart, $placeCaretAtEnd } from './tables.ts';
import { $insertSpans } from './typing.ts';

/**
 * AIに直してもらうために選んだところ。変更案を待つ間にも、本文は変わりうる。
 * 選んだときの行を覚えておき、1文字でも変わっていたら、置き換えない。
 */
export interface Passage {
  /** 選んだ文章。1行の途中だけなら、行頭の記号は付けない。 */
  markdown: string;
  /**
   * 1行の途中か、表の1つのセルの中だけを選んだなら、その範囲。何行かにまたがるなら、行の全体を選んだことにしてnull。
   */
  part: { start: number; end: number } | null;
  lines: { key: NodeKey; line: Line }[];
}

/** いま選んでいるところ。文字を選んでいなければnull。 */
export function $selectedPassage(): Passage | null {
  const range = $getSelectedRange();
  if (!range) return null;
  const selected = $selectedLines();
  // 行の頭で選び終えたとき、その行には何も選ばれていない。
  const last = selected.at(-1);
  if (selected.length > 1 && last && $offsetOf(range.to, last) === 0) selected.pop();
  // いくつかのセルを選んだら、表の行の全体を選んだことにする。
  const nodes = selected.length > 1 ? [...new Set(selected.map($blockOf))] : selected;
  const lines = nodes.map((node) => ({ key: node.getKey(), line: $readLine(node) }));
  const [node] = nodes;
  if (!node || !lines.some(({ line }) => lineText(line).trim())) return null;

  if (nodes.length === 1 && !$isCodeLineNode(node) && !$isTableRowNode(node)) {
    const size = node.getTextContentSize();
    const start = $offsetOf(range.from, node) ?? 0;
    const end = $lineOf(range.to.getNode())?.is(node) ? ($offsetOf(range.to, node) ?? size) : size;
    const { spans } = $readLine(node, start, end);
    if (!spans.some((span) => span.text.trim())) return null;
    const markdown = formatMarkdown([{ kind: 'text', indent: 0, spans }]);
    const isPart = start > 0 || end < size || $isTableCellNode(node);
    return { markdown, part: isPart ? { start, end } : null, lines };
  }
  // 深い箇条書きだけを選んだときも、浅い段から始まるようにする。
  const shift = Math.max(0, shallowest(lines.map(({ line }) => line)) - 1);
  const shifted = lines.map(({ line }) => ({ ...line, indent: line.indent - shift }));
  return { markdown: formatMarkdown(shifted), part: null, lines };
}

const shallowest = (lines: readonly Line[]) => Math.min(...lines.map((line) => line.indent));

const $nodeAt = (key: NodeKey): ElementNode | null => {
  const node = $getNodeByKey(key);
  return $isElementNode(node) && node.isAttached() ? node : null;
};

/** 選んだときのまま、同じ並びで残っている行。1つでも変わっていればnull。 */
function $unchangedLines({ lines }: Passage): ElementNode[] | null {
  const nodes: ElementNode[] = [];
  for (const { key, line } of lines) {
    const node = $nodeAt(key);
    const before = nodes.at(-1);
    if (!node || (before && !before.getNextSibling()?.is(node))) return null;
    if (JSON.stringify($readLine(node)) !== JSON.stringify(line)) return null;
    nodes.push(node);
  }
  return nodes;
}

export const $isPassageUnchanged = (passage: Passage): boolean => $unchangedLines(passage) !== null;

/** 選んだところを、直した文章に置き換える。待っている間に変わっていたら、何もせずfalseを返す。 */
export function $replacePassage(passage: Passage, markdown: string): boolean {
  const nodes = $unchangedLines(passage);
  const [first] = nodes ?? [];
  const lines = readResult(passage, markdown);
  if (!nodes || !first || !lines.length) return false;

  if (passage.part) {
    const { start, end } = passage.part;
    const spans = joinLines(lines);
    $deleteBetween(first, start, end);
    $insertSpans(first, start, spans);
    $syncReferences(first);
    $placeCaret(first, start + sizeOf(spans));
    return true;
  }
  const before = passage.lines.map(({ line }) => line);
  $rewriteLines(nodes, before, keepShape(before, lines));
  return true;
}

/** 1行だけのときは、見出しや引用であることを見せずに頼んでいる。もとの形のまま、文字だけを直す。 */
function keepShape([line, ...others]: readonly Line[], lines: Line[]): Line[] {
  if (!line || others.length || line.kind === 'code' || line.kind === 'row') return lines;
  return lines.map((next, index) =>
    next.kind === 'text' && (index === 0 || line.kind === 'quote')
      ? { ...line, indent: next.indent, spans: next.spans }
      : next,
  );
}

/** 直した文章を、選んだところのすぐ下に入れる。もとの文章は変えない。選んだ行がすべて消えていればfalse。 */
export function $insertBelowPassage(passage: Passage, markdown: string): boolean {
  const above = passage.lines
    .toReversed()
    .map(({ key }) => $nodeAt(key))
    .find((node) => node !== null);
  const lines = readResult(passage, markdown);
  if (!above || !lines.length) return false;
  $insertAfter(above, lines);
  return true;
}

/** 直した文章を行にする。箇条書きを直したものは、もとと同じ深さから始める。 */
function readResult({ lines }: Passage, markdown: string): Line[] {
  const parsed = parseMarkdown(markdown.trim());
  if (!parsed.some((line) => lineText(line).trim())) return [];
  const base = shallowest(lines.map(({ line }) => line));
  const shift = base > 0 ? base - shallowest(parsed) : 0;
  return parsed.map((line) => ({ ...line, indent: Math.min(MAX_INDENT, line.indent + shift) }));
}

const sizeOf = (spans: readonly Span[]) => spans.reduce((sum, span) => sum + span.text.length, 0);

function $insertAfter(line: ElementNode, lines: readonly Line[]): void {
  const above = $endOfLine($blockOf(line));
  const below = above.getNextSibling();
  let last = above;
  for (const next of lines) {
    const node = $createLineNode(next);
    last.insertAfter(node);
    last = node;
  }
  $placeCaretAtEnd(last);
  $keepApart(above, above.getNextSibling());
  $keepApart(last, below);
}

/**
 * 行を作り直さず、違うところだけを直す。作り直すと、同じときにほかの人がその行に書いた文字が、
 * 行と一緒に消えてしまう。
 */
function $rewriteLines(
  nodes: readonly ElementNode[],
  before: readonly Line[],
  after: readonly Line[],
): void {
  const isSame = (a: Line | undefined, b: Line | undefined) =>
    a !== undefined && b !== undefined && contentOf(a) === contentOf(b);
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && isSame(before[head], after[head])) head++;
  let tail = 0;
  while (tail < shorter - head && isSame(before.at(-1 - tail), after.at(-1 - tail))) tail++;

  const old = nodes.slice(head, nodes.length - tail);
  const next = after.slice(head, after.length - tail);
  let last = nodes[head - 1] ?? null;
  for (const [index, line] of next.entries()) {
    const node = old[index];
    if (node) last = $rewriteLine(node, line);
    else {
      const added = $createLineNode(line);
      if (last) last.insertAfter(added);
      else nodes[0]?.insertBefore(added);
      last = added;
    }
  }
  for (const node of old.slice(next.length)) node.remove();
  const end = tail > 0 ? nodes.at(-1) : last;
  if (end) $placeCaretAtEnd(end);
}

/** 行の中身。番号は、行が増えたり減ったりすると変わるので、比べない。 */
const contentOf = (line: Line) =>
  JSON.stringify(line.kind === 'number' ? { ...line, start: 0 } : line);

function $rewriteLine(node: ElementNode, line: Line): ElementNode {
  if (line.kind === 'row' && $isTableRowNode(node)) return $rewriteRow(node, line);
  const now = $readLine(node);
  if (line.kind === 'row' || now.kind === 'row') {
    const made = $createLineNode(line);
    node.replace(made);
    return made;
  }
  let target = node;
  if (line.kind === 'task' && $isTaskLineNode(node)) node.setDone(line.isDone);
  else if (shapeOf(now) !== shapeOf(line)) {
    target = $createLineNode({ ...line, spans: [] });
    node.replace(target, true);
  }
  target.setIndent(line.indent);
  $rewriteSpans(target, now.spans, line.spans);
  return target;
}

function $rewriteRow(row: TableRowNode, line: RowLine): ElementNode {
  const cells = row.getCells();
  for (const [index, spans] of splitCells(line.spans).entries()) {
    const align = line.aligns[index];
    const cell = cells[index] ?? $createTableCellNode(align);
    if (!cell.isAttached()) row.append(cell);
    if (align && cell.getAlign() !== align) cell.setAlign(align);
    $rewriteSpans(cell, $readLine(cell).spans, spans);
  }
  for (const cell of cells.slice(line.aligns.length)) cell.remove();
  row.setDepth(line.indent);
  return row;
}

function $rewriteSpans(target: ElementNode, now: readonly Span[], next: readonly Span[]): void {
  const before = charactersOf(now);
  const after = charactersOf(next);
  const isSame = (a: Character | undefined, b: Character | undefined) =>
    a?.text === b?.text && a?.format === b?.format;
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && isSame(before[head], after[head])) head++;
  let tail = 0;
  while (tail < shorter - head && isSame(before.at(-1 - tail), after.at(-1 - tail))) tail++;

  const start = sizeOf(before.slice(0, head));
  $deleteBetween(target, start, start + sizeOf(before.slice(head, before.length - tail)));
  $insertSpans(target, start, after.slice(head, after.length - tail));
  $syncReferences(target);
}

const shapeOf = (line: Line) =>
  JSON.stringify([
    line.kind,
    line.kind === 'heading' ? line.level : null,
    line.kind === 'code' ? line.language : null,
  ]);

interface Character extends Span {
  format: string;
}

/** 絵文字の途中で分けないように、1文字ずつに分ける。 */
const charactersOf = (spans: readonly Span[]): Character[] =>
  spans.flatMap(({ text, formats }) =>
    [...text].map((character) => ({ text: character, formats, format: formats.join() })),
  );
