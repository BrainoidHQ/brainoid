import { isAiName, type PageFacts, pageKey, WHEN_RELATIONS } from '@brainoid/contract';
import { formatFacts, maskedLine, takeFacts } from './fact-lines.ts';
import { joinSpans, type Line, lineText, type Span } from './lines.ts';
import { parseMarkdown } from './markdown.ts';
import { type Reference, type ReferenceTarget, scanReferences, scanUrls } from './references.ts';
import { addresseeOf } from './replies.ts';

/** エージェントのページの読み取りと、エージェントが書いた文章の手入れ。 */

export interface AgentPage {
  /** 指示の全文。欄に書いたことも含む。承認した版と、いまの版を見比べるのに使う。 */
  text: string;
  /** 「いつ」の欄に書かれている文字。なければnull。 */
  when: string | null;
}

/** 種類がエージェントのページの欄と本文を、指示として読む。 */
export const readAgent = (facts: PageFacts, lines: readonly Line[]): AgentPage => ({
  text: formatFacts(facts, lines),
  when: whenOf(facts),
});

/** 承認した指示の全文から、「いつ」を読み直す。 */
export const readWhen = (text: string): string | null =>
  whenOf(takeFacts(parseMarkdown(text), undefined, 'agent').facts);

const whenOf = ({ properties }: PageFacts): string | null =>
  properties.find(({ name }) => WHEN_RELATIONS.includes(pageKey(name)))?.values.join('、') || null;

// ---- エージェントが書いた文章 ----

/**
 * 参照の書き方のうち、AIに書かせないものを外す。
 * - アイコン：ほかの人が話したように見えてしまう
 * - 画像：開いただけで外のサーバーへつながり、ノートの中身をURLに載せて送らされるおそれがある。
 *   押すまで開かないリンクにする
 * - AIやエージェントへのメンション：人が頼んだ行に見えてしまう。名前やリンクだけを残す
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
        const isRequest = addresseeOf(target) !== null;
        if (!isIcon && !isRequest && target.kind !== 'image') continue;
        text += span.text.slice(from, start);
        if (isRequest) text += span.text.slice(start + 1, end);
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
  scanReferences(maskedLine(line)).find(
    ({ target }) => ['image', 'icon'].includes(target.kind) || addresseeOf(target) !== null,
  )?.start ?? null;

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

/**
 * 書かせない行き先のリンクを、文字だけにする。返事はやり直しを頼めないので、断る代わりに外す。
 * 書式で分けて書かれていても見落とさないように、行をつなげて読む。
 * scopeがlinksなら、コードの中のURLのように、押しても開かない文字は残す。
 */
export function withoutLinks(
  lines: readonly Line[],
  isUnwanted: (target: ReferenceTarget) => boolean,
  scope: 'all' | 'links' = 'all',
): Line[] {
  return lines.map((line) => {
    let next = line;
    for (;;) {
      const text = maskedLine(next);
      const found = scanReferences(text).find(({ target }) => isUnwanted(target));
      if (found) {
        next = { ...next, spans: replaceText(next.spans, found, labelOf(found, text)) };
        continue;
      }
      if (scope === 'links') return next;
      const hidden = hiddenUrls(next).find(({ url }) => isUnwanted({ kind: 'url', url }));
      if (!hidden) return next;
      next = { ...next, spans: replaceText(next.spans, hidden, OMITTED) };
    }
  });
}

const OMITTED = '（URLは省きました）';

/**
 * コードや [[ ]] の中に、文字として書かれたURL。押しても開かないが、
 * あとでAIが検索の結果などで読み返すと、ふつうのURLと見分けられない。
 */
function hiddenUrls(line: Line) {
  const links = scanReferences(maskedLine(line)).flatMap(({ target }) =>
    target.kind === 'url' || target.kind === 'image'
      ? scanUrls(target.url).map(({ url }) => url)
      : [],
  );
  return scanUrls(lineText(line)).filter(({ url }) => !links.includes(url));
}

function labelOf({ target, parts }: Reference, text: string): string {
  if (target.kind === 'image') return target.alt;
  if (target.kind === 'url' && parts.length === 1) return OMITTED;
  return parts.map(({ start, end, syntax }) => (syntax ? '' : text.slice(start, end))).join('');
}

function replaceText(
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

export interface AgentReferences {
  /** 押すと開くもの。 */
  links: string[];
  /** コードの中のように、リンクにならない書き方のものも含む。 */
  urls: string[];
  /** 「[[/ほかのプロジェクト/ページ]]」のように、外を指すリンク。 */
  outside: string[];
}

/** 行き先の一覧。書かせてよいかはurlsとoutsideで確かめ、読んだURLとして覚えるのはlinksだけにする。 */
export function referencesOf(lines: readonly Line[]): AgentReferences {
  const found: AgentReferences = { links: [], urls: [], outside: [] };
  for (const line of lines) {
    for (const { target } of scanReferences(maskedLine(line))) {
      if (target.kind === 'url' || target.kind === 'image') {
        found.links.push(target.url);
        found.urls.push(target.url);
      }
      if (target.kind === 'page' && target.title.startsWith('/')) found.outside.push(target.title);
    }
    found.urls.push(...hiddenUrls(line).map(({ url }) => url));
  }
  return found;
}
