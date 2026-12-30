import {
  $createTextNode,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  $isTextNode,
  type ElementNode,
  type LexicalEditor,
  type LexicalNode,
  type PointType,
  TextNode,
} from 'lexical';
import {
  $createReferenceNode,
  $isCodeLineNode,
  $isReferenceNode,
  $isSyntaxNode,
  $isTableCellNode,
  ReferenceNode,
  SyntaxNode,
} from './nodes.ts';
import { $leaves, $lineOf, $offsetOf, $setPoint, $splitAtEach, type Leaf } from './positions.ts';
import { findRelation, type Reference, scanReferences } from './references.ts';

/**
 * 行の文字を読み、参照の印を今の文字に合わせる。
 *
 * 書いた本人の編集に続けてだけ動く。ほかの人の更新を受け取ったときには
 * 動かないので、2人の画面が互いに直し合うことはない。
 */
export function registerReferences(editor: LexicalEditor): () => void {
  const sync = (node: LexicalNode) => {
    const line = $lineOf(node);
    if (line) $syncReferences(line);
  };
  const removers = [
    editor.registerNodeTransform(TextNode, sync),
    editor.registerNodeTransform(SyntaxNode, sync),
    editor.registerNodeTransform(ReferenceNode, sync),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}

const MASK = '\u{fffc}';
export const maskText = (text: string, hidden: boolean) =>
  hidden ? MASK.repeat(text.length) : text;

/** コードの部分を隠した行の文字。参照や記号を探すときに使う。文字数は変わらない。 */
export function $maskedText(line: ElementNode): string {
  return $leaves(line)
    .map(({ node }) =>
      maskText(node.getTextContent(), !$isTextNode(node) || node.hasFormat('code')),
    )
    .join('');
}

/** 行頭の「関係名::」が、どの文字の範囲にあるか。画面で色を薄くするのに使う。 */
export function $relationRange(line: ElementNode) {
  if ($isCodeLineNode(line) || $isTableCellNode(line)) return null;
  const relation = findRelation($maskedText(line));
  if (!relation) return null;
  const leaves = $leaves(line);
  const at = (offset: number) => {
    const leaf = leaves.find(({ start, end }) => start <= offset && offset <= end && start < end);
    return leaf && { key: leaf.node.getKey(), offset: offset - leaf.start };
  };
  const [start, end] = [at(relation.start), at(relation.stop)];
  return start && end ? { start, end } : null;
}

export function $syncReferences(line: ElementNode): void {
  const leaves = $leaves(line);
  // 変換中の文字に触ると、日本語入力が途切れる。確定したときにもう一度呼ばれる。
  if (leaves.some(({ node }) => $isTextNode(node) && node.isComposing())) return;

  const wanted = $isCodeLineNode(line) ? [] : scanReferences($maskedText(line));
  if (isInSync(line, leaves, wanted)) return;

  const restore = $rememberSelection(line);
  $splitAtEach(
    line,
    wanted.flatMap(({ parts }) => parts.flatMap(({ start, end }) => [start, end])),
  );
  $rebuild(line, wanted);
  restore();
}

/** 行の先頭から順に見ていき、文字のあるところの参照が、何番目かを答える。なければ-1。 */
function follow(wanted: readonly Reference[]): (leaf: Leaf) => number {
  let index = 0;
  return ({ start, end }) => {
    while (wanted[index] && (wanted[index] as Reference).end <= start) index++;
    const reference = wanted[index];
    return reference && reference.start < end ? index : -1;
  };
}

function isInSync(line: ElementNode, leaves: Leaf[], wanted: Reference[]): boolean {
  const wrappers = line.getChildren().filter($isReferenceNode);
  if (wrappers.length !== wanted.length) return false;
  const indexOf = follow(wanted);
  return leaves.every((leaf) => {
    const { node, start, end } = leaf;
    const parent = node.getParent();
    const wrapper = $isReferenceNode(parent) ? parent : null;
    const index = indexOf(leaf);
    const reference = wanted[index];
    if (!reference) return wrapper === null && !$isSyntaxNode(node);
    if (!wrapper?.is(wrappers[index])) return false;
    const part = reference.parts.find(
      (candidate) => candidate.start <= start && end <= candidate.end,
    );
    return part !== undefined && part.syntax === $isSyntaxNode(node);
  });
}

function $rebuild(line: ElementNode, wanted: Reference[]): void {
  const leaves = $leaves(line);
  // 前からある印を使い回す。印を付け直すより、相手の編集とぶつかりにくい。
  const free = new Set(line.getChildren().filter($isReferenceNode));
  const children: LexicalNode[] = [];
  const indexOf = follow(wanted);
  for (const leaf of leaves) {
    const { node, start, end } = leaf;
    const reference = wanted[indexOf(leaf)];
    const part = reference?.parts.find(
      (candidate) => candidate.start <= start && end <= candidate.end,
    );
    if (!reference || !part || start === end) {
      children.push($asText(node, false));
      continue;
    }
    if (start === reference.start) {
      const parent = node.getParent();
      const reused = $isReferenceNode(parent) && free.delete(parent) ? parent : null;
      children.push(reused ?? $createReferenceNode());
    }
    const wrapper = children.at(-1);
    if ($isElementNode(wrapper))
      $collect(wrapper, $asText(node, part.syntax), start === reference.start);
  }
  line.splice(0, line.getChildrenSize(), children);
}

/** 印の中身を、先頭の文字が来たところから入れ直す。 */
function $collect(wrapper: ElementNode, node: LexicalNode, isFirst: boolean): void {
  if (isFirst) wrapper.splice(0, wrapper.getChildrenSize(), [node]);
  else wrapper.append(node);
}

function $asText(node: LexicalNode, syntax: boolean): LexicalNode {
  if (!$isTextNode(node) || $isSyntaxNode(node) === syntax) return node;
  const text = node.getTextContent();
  const made = syntax ? new SyntaxNode(text) : $createTextNode(text);
  return made.setFormat(node.getFormat());
}

function $rememberSelection(line: ElementNode): () => void {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return () => {};
  const remember = (point: PointType) => {
    const offset = $offsetOf(point, line);
    return () => {
      if (offset !== null) $setPoint(point, line, offset);
    };
  };
  const restoreAnchor = remember(selection.anchor);
  const restoreFocus = remember(selection.focus);
  return () => {
    restoreAnchor();
    restoreFocus();
  };
}
