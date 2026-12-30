import { $createHeadingNode, $isHeadingNode } from '@lexical/rich-text';
import {
  $createParagraphNode,
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  type ElementNode,
} from 'lexical';
import { FORMATS, type Format } from './lines.ts';
import {
  $createCodeLineNode,
  $createNumberLineNode,
  $createQuoteLineNode,
  $createTaskLineNode,
  $isCodeLineNode,
  $isDividerLineNode,
  $isNumberLineNode,
  $isQuoteLineNode,
  $isTableCellNode,
  $isTaskLineNode,
} from './nodes.ts';
import {
  $leaves,
  $lineOf,
  $offsetOf,
  $placeCaret,
  $selectedLines,
  $setPoint,
  $textLines,
  $textsBetween,
} from './positions.ts';
import { $maskedText, $syncReferences } from './reference-sync.ts';
import { scanReferences } from './references.ts';
import { $insertSpans } from './typing.ts';

/** ボタンやメニューから変える、文字の書式と行の形。記号を知らなくても、同じものを作れるようにする。 */

/** 行を作り直しても、選んだ範囲を変えない。 */
function $keepSelection($change: () => void): void {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) {
    $change();
    return;
  }
  const restore = [selection.anchor, selection.focus].map((point) => {
    const line = $lineOf(point.getNode());
    const offset = line && $offsetOf(point, line);
    const index = $textLines().findIndex((candidate) => candidate.is(line));
    return () => {
      const now = $textLines()[index];
      if (now && offset !== null) $setPoint(point, now, offset);
    };
  });
  $change();
  for (const place of restore) place();
}

// ---- 選んだ文字の書式 ----

interface Stretch {
  line: ElementNode;
  start: number;
  end: number;
}

/**
 * 選んだ範囲のうち、書式を付けられるところ。コードの行は書式を持てないので外す。
 * リンクは一部だけ書式を変えても保存できないので、少しでも選ばれていれば全体を含める。
 */
function $selectedStretches(): Stretch[] {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || selection.isCollapsed()) return [];
  const [from, to] = selection.isBackward()
    ? [selection.focus, selection.anchor]
    : [selection.anchor, selection.focus];
  return $selectedLines().flatMap((line) => {
    if ($isCodeLineNode(line)) return [];
    let start = $offsetOf(from, line) ?? 0;
    let end = $offsetOf(to, line) ?? line.getTextContentSize();
    if (!line.getTextContent().slice(start, end).trim()) return [];
    const touched = scanReferences($maskedText(line)).filter(
      (reference) => reference.start < end && start < reference.end,
    );
    for (const reference of touched) {
      start = Math.min(start, reference.start);
      end = Math.max(end, reference.end);
    }
    return [{ line, start, end }];
  });
}

/** 選んだ文字のすべてに付いている書式。書式を付けられる文字を選んでいなければnull。 */
export function $selectedFormats(): Format[] | null {
  const texts = $selectedStretches().flatMap(({ line, start, end }) =>
    $leaves(line).flatMap((leaf) =>
      $isTextNode(leaf.node) &&
      leaf.start < end &&
      start < leaf.end &&
      leaf.node.getTextContent().trim()
        ? [leaf.node]
        : [],
    ),
  );
  if (texts.length === 0) return null;
  return FORMATS.filter((format) => texts.every((text) => text.hasFormat(format)));
}

/** 選んだ文字に書式を付ける。すべてに付いていれば外す。選んだ範囲は変わらない。 */
export function $toggleSelectedFormat(format: Format): void {
  const formats = $selectedFormats();
  if (!formats) return;
  const on = !formats.includes(format);
  $keepSelection(() => {
    for (const { line, start, end } of $selectedStretches()) {
      for (const text of $textsBetween(line, start, end)) {
        if (text.hasFormat(format) !== on) text.toggleFormat(format);
      }
      $syncReferences(line);
    }
  });
}

/** 選んだ文字をリンクにできるなら、その場所。1行の中の、まだリンクもコードも含まない文字だけ。 */
function $linkableStretch(): Stretch | null {
  const [stretch, ...others] = $selectedStretches();
  if (!stretch || others.length || $selectedLines().length !== 1) return null;
  const text = stretch.line.getTextContent().slice(stretch.start, stretch.end);
  const start = stretch.start + (text.length - text.trimStart().length);
  const end = start + text.trim().length;
  const masked = $maskedText(stretch.line).slice(start, end);
  if (/[[\]\u{fffc}]/u.test(masked) || scanReferences(masked).length) return null;
  return { line: stretch.line, start, end };
}

export const $canLinkSelection = (): boolean => $linkableStretch() !== null;

/** 選んだ文字を、同じ名前のノートへのリンクにする。 */
export function $linkSelection(): void {
  const stretch = $linkableStretch();
  if (!stretch) return;
  const { line, start, end } = stretch;
  $insertSpans(line, end, [{ text: ']]', formats: [] }]);
  $insertSpans(line, start, [{ text: '[[', formats: [] }]);
  $syncReferences(line);
  $placeCaret(line, end + 4);
}

// ---- 行の形 ----

export type LineStyle =
  'text' | 'bullet' | 'number' | 'task' | 'heading1' | 'heading2' | 'heading3' | 'quote' | 'code';

/** 一覧の行。いちばん浅くても、1段は字下げする。 */
const isList = (style: LineStyle) => ['bullet', 'number', 'task'].includes(style);

/** 形を変えられる行。表のセルと区切り線は、変えられない。 */
const $selectedPlainLines = (): ElementNode[] =>
  $selectedLines().filter((line) => !$isTableCellNode(line) && !$isDividerLineNode(line));

function $styleOf(line: ElementNode): LineStyle {
  if ($isHeadingNode(line)) return `heading${line.getTag().slice(1)}` as LineStyle;
  if ($isQuoteLineNode(line)) return 'quote';
  if ($isCodeLineNode(line)) return 'code';
  if ($isTaskLineNode(line)) return 'task';
  if ($isNumberLineNode(line)) return 'number';
  return line.getIndent() > 0 ? 'bullet' : 'text';
}

/** 選んだ範囲に、形を変えられる行があるか。 */
export const $canStyleLines = (): boolean => $selectedPlainLines().length > 0;

/** 選んだ行がすべて同じ形なら、その形。 */
export function $selectedLineStyle(): LineStyle | null {
  const [first, ...rest] = $selectedPlainLines().map($styleOf);
  return first && rest.every((style) => style === first) ? first : null;
}

/** 選んだ行を、この形にする。 */
export function $setLineStyle(style: LineStyle): void {
  $keepSelection(() => {
    for (const line of $selectedPlainLines()) $restyle(line, style);
  });
}

/** 選んだ行を、この形にする。すべてがもうこの形なら、ふつうの行に戻す。 */
export function $toggleLineStyle(style: LineStyle): void {
  if ($selectedLineStyle() !== style) {
    $setLineStyle(style);
    return;
  }
  $keepSelection(() => {
    for (const line of $selectedPlainLines()) {
      // 箇条書きの中の引用は、引用だけをやめる。
      $restyle(line, !isList(style) && line.getIndent() > 0 ? 'bullet' : 'text');
    }
  });
}

function $restyle(line: ElementNode, style: LineStyle): void {
  if ($styleOf(line) === style) return;
  if (isList(style)) line.setIndent(Math.max(1, line.getIndent()));
  else if (style !== 'quote' && style !== 'code') line.setIndent(0);
  const isParagraph = ['text', 'bullet'].includes($styleOf(line));
  if (isParagraph && ['text', 'bullet'].includes(style)) return;

  const next = $createEmpty(style);
  next.setIndent(line.getIndent());
  if (style === 'code') {
    // コードの行は、書式を持たない。
    for (const { node } of $leaves(line)) if ($isTextNode(node)) node.setFormat(0);
  }
  line.replace(next, true);
  $syncReferences(next);
}

function $createEmpty(style: LineStyle): ElementNode {
  switch (style) {
    case 'heading1':
      return $createHeadingNode('h1');
    case 'heading2':
      return $createHeadingNode('h2');
    case 'heading3':
      return $createHeadingNode('h3');
    case 'quote':
      return $createQuoteLineNode();
    case 'code':
      return $createCodeLineNode();
    case 'number':
      return $createNumberLineNode();
    case 'task':
      return $createTaskLineNode();
    default:
      return $createParagraphNode();
  }
}
