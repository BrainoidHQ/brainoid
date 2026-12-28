import { AGENT_TYPES, isAiName, pageKey, TYPE_RELATIONS, WHEN_RELATIONS } from '@brainoid/contract';
import { $createTextNode, $getRoot, $isParagraphNode } from 'lexical';
import {
  $createLineNode,
  $readLines,
  joinSpans,
  type Line,
  lineText,
  type Span,
  textLine,
} from './lines.ts';
import { formatMarkdown } from './markdown.ts';
import { $lines } from './positions.ts';
import { $relationRange, $syncReferences, maskText } from './reference-sync.ts';
import { findRelation, pageLink, readRelation, scanReferences } from './references.ts';

/** エージェントのページの読み取りと、エージェントが書いた文章の手入れ。 */

export interface AgentPage {
  /** 指示の全文。承認した版と、いまの版を見比べるのに使う。 */
  text: string;
  /** 「いつ:: 」に書かれている文字。なければnull。 */
  when: string | null;
}

const isOneOf = (names: readonly string[], name: string) =>
  names.some((one) => pageKey(one) === pageKey(name));

/** 「type:: [[エージェント]]」と書いたページなら、指示を読む。 */
export function readAgent(lines: readonly Line[]): AgentPage | null {
  let isAgent = false;
  let when: string | null = null;
  for (const line of lines) {
    const text = maskedLine(line);
    const relation = findRelation(text);
    if (!relation) continue;
    if (isOneOf(TYPE_RELATIONS, relation.name)) isAgent ||= hasAgentLink(text);
    else if (isOneOf(WHEN_RELATIONS, relation.name)) {
      when ??= lineText(line).slice(relation.stop).trim();
    }
  }
  return isAgent ? { text: formatMarkdown(lines).trim(), when } : null;
}

const hasAgentLink = (text: string) =>
  scanReferences(text).some(
    ({ target }) => target.kind === 'page' && isOneOf(AGENT_TYPES, target.title),
  );

/** 開いているページを読む。ふつうのページでは、行をざっと見るだけで終わる。 */
export function $readAgent(): AgentPage | null {
  const mayBe = $lines().some((line) => {
    const text = line.getTextContent();
    return text.includes('::') && isAgentName(text);
  });
  return mayBe ? readAgent($readLines()) : null;
}
const isAgentName = (text: string) => {
  const key = pageKey(text);
  return AGENT_TYPES.some((name) => key.includes(pageKey(name)));
};

/** 「関係名:: [[つなぐ先]]」の行を足す。すでにある名前つきリンクの続きか、なければ本文の終わりに置く。 */
export function $addRelation(relation: string, target: string): void {
  const text = `${relation}:: ${pageLink(target)}`;
  const lines = $lines();
  const last = lines.at(-1);
  const before = lines.findLast((line) => $relationRange(line));
  if (before) before.insertAfter($createLineNode(textLine(text)));
  else if ($isParagraphNode(last) && !last.getTextContent()) {
    // 空の行は、消して置き換えずに、書き足す。だれかがいま、そこに書いているかもしれない。
    last.append($createTextNode(text));
    $syncReferences(last);
  } else $getRoot().append($createLineNode(textLine(text)));
}

// ---- エージェントが書いた文章 ----

/** 書式を無視した行の文字。コードの中は隠す。参照を探すときに使う。 */
export const maskedLine = (line: Line): string =>
  line.kind === 'code'
    ? ''
    : line.spans.map((span) => maskText(span.text, span.formats.includes('code'))).join('');

/**
 * 参照の書き方のうち、AIに書かせないものを外す。
 * - アイコン：ほかの人が話したように見えてしまう
 * - 画像：開いただけで外のサーバーへつながり、ノートの中身をURLに載せて送らされるおそれがある。
 *   押すまで開かないリンクにする
 */
export function withoutFigures(
  spans: readonly Span[],
  isUnwantedIcon: (name: string) => boolean = isAiName,
): Span[] {
  return joinSpans(
    spans.map((span) => {
      if (span.formats.includes('code')) return span;
      let text = '';
      let from = 0;
      for (const { start, end, target } of scanReferences(span.text)) {
        const isIcon = target.kind === 'icon' && isUnwantedIcon(target.name);
        if (!isIcon && target.kind !== 'image') continue;
        text += span.text.slice(from, start);
        if (target.kind === 'image') {
          text += target.alt ? `[${target.alt}](${target.url})` : target.url;
        }
        from = end;
      }
      return { ...span, text: text + span.text.slice(from) };
    }),
  );
}

/** エージェントが作るページの本文を、そのまま置いてよい形にする。 */
export function tidyAgentLines(lines: readonly Line[], title: string): Line[] {
  const tidy = lines.map((line): Line => {
    if (line.kind === 'code') return line;
    let next: Line = { ...line, spans: trimSpans(withoutFigures(line.spans, () => true)) };
    // 書式で分けて書かれた画像やアイコンは、行をつなげて読んだときに現れる。空白を入れて崩す。
    for (let found = figureIn(next); found !== null; found = figureIn(next)) {
      next = { ...next, spans: insertSpace(next.spans, found + 1) };
    }
    return next;
  });
  // タイトルは別にあるので、同じ見出しから始まっていたら外す。
  const [first] = tidy;
  const isTitle = first?.kind === 'heading' && pageKey(lineText(first)) === pageKey(title);
  const body = isTitle ? tidy.slice(1) : tidy;
  const from = body.findIndex((line) => lineText(line).trim());
  const to = body.findLastIndex((line) => lineText(line).trim());
  return from === -1 ? [] : body.slice(from, to + 1);
}

/** アイコンを外したあとに残る、行の端の空白を落とす。 */
function trimSpans(spans: readonly Span[]): Span[] {
  const last = spans.length - 1;
  return joinSpans(
    spans.map((span, index) => {
      if (span.formats.includes('code')) return span;
      let { text } = span;
      if (index === 0) text = text.trimStart();
      if (index === last) text = text.trimEnd();
      return { ...span, text };
    }),
  );
}

const figureIn = (line: Line): number | null =>
  scanReferences(maskedLine(line)).find(({ target }) => ['image', 'icon'].includes(target.kind))
    ?.start ?? null;

function insertSpace(spans: readonly Span[], at: number): Span[] {
  let left = at;
  let isDone = false;
  return joinSpans(
    spans.map((span) => {
      if (isDone || left > span.text.length) {
        left -= span.text.length;
        return span;
      }
      isDone = true;
      return { ...span, text: `${span.text.slice(0, left)} ${span.text.slice(left)}` };
    }),
  );
}

export interface AgentReferences {
  urls: string[];
  /** 「[[/ほかのプロジェクト/ページ]]」のように、外を指すリンク。 */
  outside: string[];
  isAgent: boolean;
}

/** 書かせてよいかを確かめるための、行き先の一覧。 */
export function referencesOf(lines: readonly Line[]): AgentReferences {
  const found: AgentReferences = { urls: [], outside: [], isAgent: false };
  for (const line of lines) {
    const text = maskedLine(line);
    const relation = readRelation(text);
    if (relation && isOneOf(TYPE_RELATIONS, relation)) found.isAgent ||= hasAgentLink(text);
    for (const { target } of scanReferences(text)) {
      if (target.kind === 'url' || target.kind === 'image') found.urls.push(target.url);
      if (target.kind === 'page' && target.title.startsWith('/')) found.outside.push(target.title);
    }
  }
  return found;
}
