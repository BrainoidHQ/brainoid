import { isAiName } from '@brainoid/contract';
import { $isElementNode, type ElementNode, type LexicalNode } from 'lexical';
import { $isReferenceNode, type ReferenceNode } from './nodes.ts';
import { $caret, $lines } from './positions.ts';

/**
 * AIへの質問と返事を、アイコンの印（refId）で結ぶ。
 *
 * 質問の行のアイコンは、もとの印のまま。返事の先頭のアイコンには、どの返事かを書いた印を付ける。
 * 行が動いても、間に人が書いても、印は一緒に動くので、場所を見失わない。
 */
const REPLY = 'reply:';

export const replyMark = (replyId: string) => `${REPLY}${replyId}`;
export const replyIdOf = (refId: string): string | null =>
  refId.startsWith(REPLY) ? refId.slice(REPLY.length) : null;

export interface FoundReference {
  node: ReferenceNode;
  line: ElementNode;
}

const $referencesIn = (line: ElementNode): ReferenceNode[] =>
  line.getChildren().filter($isReferenceNode);

export function $findReference(refId: string): FoundReference | null {
  for (const line of $lines()) {
    const node = $referencesIn(line).find((reference) => reference.getRefId() === refId);
    if (node) return { node, line };
  }
  return null;
}

/** AIのアイコンか。返事の先頭にあるものも含む。 */
export function $isAiIcon(node: LexicalNode | null | undefined): node is ReferenceNode {
  if (!$isReferenceNode(node)) return false;
  const target = node.getTarget();
  return target?.kind === 'icon' && isAiName(target.name);
}

/** 質問のために置かれた、AIのアイコン。 */
export const $isQuestionIcon = (node: LexicalNode | null | undefined): node is ReferenceNode =>
  $isAiIcon(node) && replyIdOf(node.getRefId()) === null;

export const $caretLine = (): ElementNode | null => $caret()?.line ?? null;

/** カーソルが行の終わりにあれば、その行の、AIへの質問のアイコン。 */
export function $questionAtCaret(): ReferenceNode | null {
  const caret = $caret();
  if (!caret || caret.line.getTextContent().slice(caret.offset).trim()) return null;
  return $referencesIn(caret.line).find($isQuestionIcon) ?? null;
}

/** この行と、その下に字下げされた行の、最後の行。 */
export function $endOfBlock(line: ElementNode): ElementNode {
  let last = line;
  for (let next = line.getNextSibling(); $isElementNode(next); next = next.getNextSibling()) {
    if (next.getIndent() <= line.getIndent()) break;
    last = next;
  }
  return last;
}
