import {
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  $isTextNode,
  type ElementNode,
  type LexicalNode,
  type PointType,
  type RangeSelection,
  type TextNode,
} from 'lexical';
import { $isTableCellNode, $isTableRowNode } from './nodes.ts';

/** 行の中の位置を、リンクや書式の区切りを無視した「先頭からの文字数」で扱うための道具。 */

export interface Leaf {
  node: LexicalNode;
  start: number;
  end: number;
}

/** 本文に並ぶ行。表は、1行が、セルの並びを持つ1つの行になる。 */
export const $lines = (): ElementNode[] => $getRoot().getChildren().filter($isElementNode);

/** 文字が並ぶところ。表の中ではセル、ほかでは行。 */
export const $textLines = (): ElementNode[] =>
  $lines().flatMap((line) => ($isTableRowNode(line) ? line.getCells() : [line]));

/** この場所の文字が並ぶところ。表の中ならセル、ほかなら行。 */
export function $lineOf(node: LexicalNode): ElementNode | null {
  for (let at: LexicalNode | null = node; at; at = at.getParent()) {
    if ($isTableCellNode(at)) return at;
    if ($isTableRowNode(at)) return at.getCells()[0] ?? null;
  }
  const line = node.getTopLevelElement();
  return $isElementNode(line) ? line : null;
}

/** セルなら、それがある表の行。ほかの行なら、そのまま。 */
export function $blockOf(line: ElementNode): ElementNode {
  const parent = line.getParent();
  return $isTableRowNode(parent) ? parent : line;
}

/** 行の中の文字を、先頭から順に。 */
export function $leaves(line: ElementNode): Leaf[] {
  const leaves: Leaf[] = [];
  let offset = 0;
  const visit = (node: LexicalNode) => {
    if ($isElementNode(node)) {
      for (const child of node.getChildren()) visit(child);
      return;
    }
    const start = offset;
    offset += node.getTextContentSize();
    leaves.push({ node, start, end: offset });
  };
  visit(line);
  return leaves;
}

export function $offsetOf(point: PointType, line: ElementNode): number | null {
  const node = point.getNode();
  if ($lineOf(node)?.is(line) !== true) return null;
  if ($isTextNode(node)) {
    const leaf = $leaves(line).find((candidate) => candidate.node.is(node));
    return leaf ? leaf.start + point.offset : null;
  }
  if (!$isElementNode(node)) return null;
  // 要素を指す位置は、その手前にある文字を数える。
  const next = node.getChildAtIndex(point.offset);
  const leaves = $leaves(line);
  if (next) {
    const first = $isElementNode(next) ? next.getFirstDescendant() : next;
    const leaf = leaves.find((candidate) => candidate.node.is(first));
    if (leaf) return leaf.start;
  }
  const last = $isElementNode(node) ? node.getLastDescendant() : null;
  return leaves.find((candidate) => candidate.node.is(last))?.end ?? 0;
}

export function $setPoint(point: PointType, line: ElementNode, offset: number): void {
  const leaf = $leaves(line).find(({ node, end }) => $isTextNode(node) && offset <= end);
  if (leaf) point.set(leaf.node.getKey(), Math.max(0, offset - leaf.start), 'text');
  else point.set(line.getKey(), line.getChildrenSize(), 'element');
}

export function $placeCaret(line: ElementNode, offset: number): void {
  const selection = $getSelection();
  const range = $isRangeSelection(selection) ? selection : line.select(0, 0);
  $setPoint(range.anchor, line, offset);
  $setPoint(range.focus, line, offset);
}

export interface Caret {
  line: ElementNode;
  offset: number;
}

/** 範囲を選んでいないときの、カーソルの行と位置。 */
export function $caret(): Caret | null {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return null;
  const line = $lineOf(selection.anchor.getNode());
  if (!line) return null;
  const offset = $offsetOf(selection.anchor, line);
  return offset === null ? null : { line, offset };
}

/** offsetがちょうど文字の境目に来るように、必要なら文字の途中で分ける。 */
export function $splitAt(line: ElementNode, offset: number): void {
  const leaf = $leaves(line).find(({ start, end }) => start < offset && offset < end);
  if (leaf && $isTextNode(leaf.node)) leaf.node.splitText(offset - leaf.start);
}

/** いくつもの場所で、まとめて分ける。1つずつ分けると、そのたびに行の全体を数え直す。offsetsは、小さい順に並べる。 */
export function $splitAtEach(line: ElementNode, offsets: readonly number[]): void {
  let next = 0;
  for (const { node, start, end } of $leaves(line)) {
    const inside: number[] = [];
    for (; next < offsets.length && (offsets[next] as number) < end; next++) {
      const offset = (offsets[next] as number) - start;
      if (offset > 0) inside.push(offset);
    }
    if (inside.length && $isTextNode(node)) node.splitText(...inside);
  }
}

export function $textsBetween(line: ElementNode, start: number, end: number): TextNode[] {
  $splitAt(line, start);
  $splitAt(line, end);
  return $leaves(line).flatMap((leaf) =>
    $isTextNode(leaf.node) && start <= leaf.start && leaf.end <= end && leaf.start < leaf.end
      ? [leaf.node]
      : [],
  );
}

export function $deleteBetween(line: ElementNode, start: number, end: number): void {
  for (const leaf of $leaves(line)) {
    const from = Math.max(start, leaf.start);
    const to = Math.min(end, leaf.end);
    if ($isTextNode(leaf.node) && from < to) {
      leaf.node.spliceText(from - leaf.start, to - from, '');
    }
  }
}

/** 選んでいる範囲の、先の端と後ろの端。カーソルだけならnull。 */
export function $getSelectedRange(): { from: PointType; to: PointType } | null {
  const selection = $getSelection();
  return $isRangeSelection(selection) && !selection.isCollapsed() ? $endsOf(selection) : null;
}

const $endsOf = (selection: RangeSelection): { from: PointType; to: PointType } =>
  selection.isBackward()
    ? { from: selection.focus, to: selection.anchor }
    : { from: selection.anchor, to: selection.focus };

/** 選んでいる行。カーソルだけなら、その1行。表の中では、セルを1つずつ数える。 */
export function $selectedLines(): ElementNode[] {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return [];
  const { from, to } = $endsOf(selection);
  const first = $lineOf(from.getNode());
  const last = $lineOf(to.getNode());
  const lines = $textLines();
  if (!first || !last) return lines.slice(0, 1);
  return lines.slice(
    lines.findIndex((line) => line.is(first)),
    lines.findIndex((line) => line.is(last)) + 1,
  );
}

/** 選んでいる行。表は、1つのセルだけを選んでいても、その行の全体になる。 */
export const $selectedBlocks = (): ElementNode[] => [...new Set($selectedLines().map($blockOf))];
