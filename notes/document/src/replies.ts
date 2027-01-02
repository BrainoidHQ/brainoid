import { isAiName } from '@brainoid/shared-contract';
import { $isElementNode, type ElementNode, type LexicalNode } from 'lexical';
import { $indentOf, $isReferenceNode, $isTableRowNode, type ReferenceNode } from './nodes.ts';
import { $blockOf, $caret, $textLines } from './positions.ts';
import type { ReferenceTarget } from './references.ts';

/**
 * AIやエージェントへの頼みごとと返事を、参照の印（refId）で結ぶ。
 *
 * 頼む行の `@AI` のメンションは、もとの印のまま。返事の先頭のAIのアイコンには、どの返事かを書いた
 * 印を付ける。行が動いても、間に人が書いても、印は一緒に動くので、場所を見失わない。
 */
const REPLY = 'reply:';

export const replyMark = (replyId: string) => `${REPLY}${replyId}`;
export const replyIdOf = (refId: string): string | null =>
  refId.startsWith(REPLY) ? refId.slice(REPLY.length) : null;

export interface FoundReference {
  node: ReferenceNode;
  /** 印のある行。表の中なら、表の行。 */
  line: ElementNode;
}

const $referencesIn = (line: ElementNode): ReferenceNode[] =>
  line.getChildren().filter($isReferenceNode);

export function $findReference(refId: string): FoundReference | null {
  for (const line of $textLines()) {
    const node = $referencesIn(line).find((reference) => reference.getRefId() === refId);
    if (node) return { node, line: $blockOf(line) };
  }
  return null;
}

/** 頼む相手。agentがnullなら、AI。 */
export interface Addressee {
  agent: string | null;
}

/** メンションの相手が、AIかノートなら返す。そのノートがエージェントかどうかは、ここではわからない。 */
export function addresseeOf(target: ReferenceTarget | null): Addressee | null {
  if (target?.kind === 'mention' && isAiName(target.name)) return { agent: null };
  if (target?.kind === 'note' && target.isMention) return { agent: target.title };
  return null;
}

export const $addresseeOf = (node: LexicalNode | null | undefined): Addressee | null =>
  $isReferenceNode(node) ? addresseeOf(node.getTarget()) : null;

export const $caretLine = (): ElementNode | null => $caret()?.line ?? null;

type IsReady = (to: Addressee, node: ReferenceNode) => boolean;

/** この行で、頼む相手になるメンション。いくつもあれば、先に書かれたもの。 */
export const $requestIn = (line: ElementNode, isReady: IsReady): ReferenceNode | null =>
  $referencesIn(line).find((node) => {
    const to = $addresseeOf(node);
    return to !== null && isReady(to, node);
  }) ?? null;

/** カーソルが行の終わりにあれば、その行の、頼む相手になるメンション。 */
export function $requestAtCaret(isReady: IsReady): ReferenceNode | null {
  const caret = $caret();
  if (!caret || caret.line.getTextContent().slice(caret.offset).trim()) return null;
  return $requestIn(caret.line, isReady);
}

/** この行と、その下に字下げされた行の、最後の行。表の中なら、表の終わりから下を見る。 */
export function $endOfBlock(line: ElementNode): ElementNode {
  let last = line;
  for (let next = line.getNextSibling(); $isElementNode(next); next = next.getNextSibling()) {
    // 字下げした行と同じ深さの表は、その行の中身。
    const isTable = $isTableRowNode(next) && ($isTableRowNode(last) || $indentOf(line) > 0);
    if ($indentOf(next) < $indentOf(line)) break;
    if ($indentOf(next) === $indentOf(line) && !isTable) break;
    last = next;
  }
  return last;
}
