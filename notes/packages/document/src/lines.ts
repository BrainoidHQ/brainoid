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
  $createQuoteLineNode,
  $isCodeLineNode,
  $isQuoteLineNode,
  MAX_INDENT,
} from './nodes.ts';
import { $leaves, $lines } from './positions.ts';
import { $syncReferences, maskText } from './reference-sync.ts';
import { scanReferences } from './references.ts';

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
);

export const lineText = (line: Line) => line.spans.map((span) => span.text).join('');

export const textLine = (text: string, indent = 0): Line => ({
  kind: 'text',
  indent,
  spans: text ? [{ text, formats: [] }] : [],
});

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

export const $readLines = (): Line[] => $lines().map((line) => $readLine(line));

/** 行の一部だけを読むこともできる。選んだ範囲をコピーするときに使う。 */
export function $readLine(line: ElementNode, from = 0, to = Number.POSITIVE_INFINITY): Line {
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
  return { kind: $isQuoteLineNode(line) ? 'quote' : 'text', indent, spans };
}

export function $createSpanNodes(spans: readonly Span[]): TextNode[] {
  return joinSpans(spans).map(({ text, formats }) => {
    const node = $createTextNode(text);
    for (const format of formats) node.toggleFormat(format);
    return node;
  });
}

export function $createLineNode(line: Line): ElementNode {
  const node = $createEmptyLine(line);
  node.append(...$createSpanNodes(line.spans));
  node.setIndent(Math.min(MAX_INDENT, line.indent));
  $syncReferences(node);
  return node;
}

function $createEmptyLine(line: Line): ElementNode {
  switch (line.kind) {
    case 'heading':
      return $createHeadingNode(`h${line.level}`);
    case 'code':
      return $createCodeLineNode(line.language);
    case 'quote':
      return $createQuoteLineNode();
    case 'text':
      return $createParagraphNode();
  }
}
