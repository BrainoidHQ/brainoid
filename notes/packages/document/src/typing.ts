import { $createHeadingNode, $isHeadingNode } from '@lexical/rich-text';
import {
  $createParagraphNode,
  $getSelection,
  $isElementNode,
  $isParagraphNode,
  $isRangeSelection,
  type ElementNode,
} from 'lexical';
import { imageSource, imageText } from './images.ts';
import {
  $createLineNode,
  $createSpanNodes,
  $readLine,
  type Line,
  lineText,
  type Span,
} from './lines.ts';
import { formatMarkdown, parseMarkdown } from './markdown.ts';
import {
  $createCodeLineNode,
  $createQuoteLineNode,
  $isCodeLineNode,
  $isQuoteLineNode,
  MAX_INDENT,
} from './nodes.ts';
import {
  $caret,
  $deleteBetween,
  $leaves,
  $lines,
  $offsetOf,
  $placeCaret,
  $selectedLines,
  $splitAt,
} from './positions.ts';
import { $maskedText, $syncReferences } from './reference-sync.ts';
import { readRelation, scanReferences } from './references.ts';

/**
 * 打っている最中の決まり。画面に依存しないので、そのままテストできる。
 * trueを返したら、その操作は済んだという意味。falseなら、いつもの動きに任せる。
 */

const setIndent = (line: ElementNode, indent: number) =>
  line.setIndent(Math.max(0, Math.min(MAX_INDENT, indent)));

/** 行頭の空白は字下げ、「- 」は箇条書き、「> 」は引用、「# 」は見出しになる。 */
export function $onSpace(): boolean {
  const caret = $caret();
  if (!caret || $isCodeLineNode(caret.line)) return false;
  const { line, offset } = caret;
  if (offset === 0) {
    setIndent(line, line.getIndent() + 1);
    return true;
  }
  const before = line.getTextContent().slice(0, offset);
  if (before === '-' && $isParagraphNode(line)) {
    $deleteBetween(line, 0, 1);
    setIndent(line, line.getIndent() + 1);
    return true;
  }
  // 日本語入力のままの「＞」でもよい。
  if (/^[>＞]$/.test(before) && $isParagraphNode(line)) {
    $deleteBetween(line, 0, 1);
    const quote = $createQuoteLineNode();
    quote.setIndent(line.getIndent());
    line.replace(quote, true);
    $placeCaret(quote, 0);
    return true;
  }
  if (/^#{1,3}$/.test(before) && $isParagraphNode(line)) {
    $deleteBetween(line, 0, offset);
    const heading = $createHeadingNode(`h${before.length as 1 | 2 | 3}`);
    line.replace(heading, true);
    $placeCaret(heading, 0);
    return true;
  }
  return false;
}

/**
 * 行頭に打たれた空白を、あとから字下げに変える。日本語入力の全角の空白や、
 * スマートフォンのキーボードは、打つ前には捕まえられない。
 */
export function $convertTypedSpace(): boolean {
  const caret = $caret();
  if (!caret || $isCodeLineNode(caret.line)) return false;
  const { line, offset } = caret;
  if (!/^(?:[->＞]|#{1,3})?[ \u3000]$/.test(line.getTextContent().slice(0, offset))) return false;
  $deleteBetween(line, offset - 1, offset);
  $placeCaret(line, offset - 1);
  return $onSpace();
}

export function $onEnter(): boolean {
  const selection = $getSelection();
  if ($isRangeSelection(selection) && !selection.isCollapsed()) selection.removeText();
  const caret = $caret();
  if (!caret) return false;
  const { line, offset } = caret;
  const text = line.getTextContent();

  if ($isCodeLineNode(line)) {
    // 空のコード行でもう一度Enterを押したら、コードを終える。
    if (!text.trim() && !$isCodeLineNode(line.getNextSibling())) {
      $deleteBetween(line, 0, text.length);
      $toParagraph(line);
      return true;
    }
    const lead = text.slice(0, offset).match(/^[ \t]*/)?.[0] ?? '';
    $splitLine(line);
    if (lead && $isRangeSelection(selection)) selection.insertText(lead);
    return true;
  }

  const fence = text.match(/^```([\w+#.-]*)$/);
  if (fence && offset === text.length && $isParagraphNode(line)) {
    const code = $createCodeLineNode(fence[1]);
    code.setIndent(line.getIndent());
    line.replace(code);
    code.select(0, 0);
    return true;
  }

  // 空の引用でもう一度Enterを押したら、引用を終える。
  if (!text && $isQuoteLineNode(line)) {
    $toParagraph(line);
    return true;
  }
  // 空の箇条書きでEnterを押したら、1段戻る。
  if (!text && line.getIndent() > 0) {
    setIndent(line, line.getIndent() - 1);
    return true;
  }
  $splitLine(line);
  return true;
}

/** カーソルの後ろを次の行に分ける。新しい行は、同じ深さから始まる。 */
function $splitLine(line: ElementNode): ElementNode | null {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return null;
  selection.insertParagraph();
  const next = line.getNextSibling();
  if (!$isElementNode(next)) return null;
  next.setIndent(line.getIndent());
  // 太字の行の次は、ふつうの文字から始める。
  if (!next.getTextContentSize()) {
    if ($isParagraphNode(next)) next.setTextFormat(0);
    selection.setFormat(0);
  }
  return next;
}

export function $onBackspace(): boolean {
  const caret = $caret();
  if (caret?.offset !== 0) return false;
  const { line } = caret;
  if (line.getIndent() > 0) {
    setIndent(line, line.getIndent() - 1);
    return true;
  }
  if (
    $isHeadingNode(line) ||
    $isQuoteLineNode(line) ||
    ($isCodeLineNode(line) && !$isCodeLineNode(line.getPreviousSibling()))
  ) {
    $toParagraph(line);
    return true;
  }
  return false;
}

function $toParagraph(line: ElementNode): void {
  const paragraph = $createParagraphNode();
  paragraph.setIndent(line.getIndent());
  line.replace(paragraph, true);
  $syncReferences(paragraph);
  $placeCaret(paragraph, 0);
}

export function $onTab(outdent: boolean): boolean {
  const lines = $selectedLines();
  const caret = $caret();
  if (caret && $isCodeLineNode(caret.line) && !outdent) {
    const selection = $getSelection();
    if ($isRangeSelection(selection)) selection.insertText('  ');
    return true;
  }
  for (const line of lines) setIndent(line, line.getIndent() + (outdent ? -1 : 1));
  return true;
}

/**
 * 選んだ行を、まとめて1行ぶん上か下へ動かす。動くのは、またがれる側の1行だけ。
 * またいだ行の文字を返す。端にいて動けなければ空、行を選んでいなければnull。
 */
export function $moveLines(direction: 'up' | 'down'): string | null {
  const lines = $selectedLines();
  const [first, last] = [lines[0], lines.at(-1)];
  if (!first || !last) return null;
  const neighbor = direction === 'up' ? first.getPreviousSibling() : last.getNextSibling();
  if (!neighbor) return '';
  // 選んだ行を動かすと、そこへ書いている人の入力が置き去りになる。隣の1行を動かす。
  if (direction === 'up') last.insertAfter(neighbor);
  else first.insertBefore(neighbor);
  return neighbor.getTextContent();
}

// 2人が同時に同じ行をまたぐと、その行が2つになる。消えるより安全なので、
// 勝手には直さず、動かした人に知らせて選んでもらう。

const $sameLines = (text: string) => $lines().filter((line) => line.getTextContent() === text);
export const $countLines = (text: string): number => $sameLines(text).length;

/** 2つになった行の、後ろのほうを消す。2人が同時に押しても、同じほうが消えて1つ残る。 */
export function $removeRepeatedLine(text: string): void {
  const same = $sameLines(text);
  if (same.length > 1) same.at(-1)?.remove();
}

export function $insertSpans(line: ElementNode, offset: number, spans: readonly Span[]): void {
  const nodes = $createSpanNodes(spans);
  $splitAt(line, offset);
  const next = $leaves(line).find((leaf) => leaf.start >= offset)?.node;
  if (next) for (const node of nodes) next.insertBefore(node);
  else line.append(...nodes);
}

// ---- リンクの候補 ----

export interface LinkBeingTyped {
  typed: string;
  /** 「著者:: [[」と書いているなら「著者」。なければ空。 */
  relation: string;
}

/** カーソルが `[[書きかけ` の中にあるとき、そこまでに書いた文字。 */
export function $linkBeingTyped(): LinkBeingTyped | null {
  const caret = $caret();
  if (!caret || $isCodeLineNode(caret.line)) return null;
  const open = $openLink(caret);
  return open && { typed: open.typed, relation: readRelation($maskedText(caret.line)) ?? '' };
}

function $openLink({ line, offset }: { line: ElementNode; offset: number }) {
  const text = $maskedText(line);
  const typed = text.slice(0, offset).match(/\[\[([^[\]]*)$/)?.[1];
  if (typed === undefined) return null;
  // すでに閉じてあるリンクなら、閉じるところまでを置き換える。
  const rest = text.slice(offset).match(/^[^[\]]*\]\]/)?.[0].length ?? 0;
  return { typed, start: offset - typed.length, end: offset + rest };
}

/** 書きかけのリンクを、選んだ名前で仕上げる。 */
export function $completeLink(name: string): boolean {
  const caret = $caret();
  const open = caret && $openLink(caret);
  if (!open) return false;
  const { line } = caret;
  $deleteBetween(line, open.start, open.end);
  $insertSpans(line, open.start, [{ text: `${name}]]`, formats: [] }]);
  $syncReferences(line);
  $placeCaret(line, open.start + name.length + 2);
  return true;
}

// ---- メンションの候補 ----

/** 「@」のあとに書いた文字。カーソルがその中にあるときだけ。メールアドレスの途中の「@」では、何も返さない。 */
export function $mentionBeingTyped(): string | null {
  return $openMention()?.typed ?? null;
}

/** 候補から選ばずに、名前の最後まで打って、空白を入れたところなら、その名前。 */
export function $mentionJustTyped(): string | null {
  return $openMention(/[ \u3000]$/)?.typed || null;
}

/** カーソルの前の「@…」。endingを渡すと、カーソルまでの文字の、それより前を見る。 */
function $openMention(ending = /$/) {
  const caret = $caret();
  if (!caret || $isCodeLineNode(caret.line)) return null;
  const { line, offset } = caret;
  const end = $maskedText(line).slice(0, offset).search(ending);
  const before = $maskedText(line).slice(0, Math.max(end, 0));
  const typed = before.match(/(?<![\w.+-])[@＠]([^\s@＠[\]\u{fffc}]*)$/u)?.[1];
  return typed === undefined ? null : { line, offset: before.length, typed };
}

/** 書きかけの「@…」を、選んだ相手へのメンションにする。続けて書けるように、空白も入れる。 */
export function $completeMention(text: string): boolean {
  const open = $openMention() ?? $openMention(/[ \u3000]$/);
  if (!open) return false;
  const { line, offset, typed } = open;
  const start = offset - typed.length - 1;
  const hasSpace = /^\s/.test(line.getTextContent().slice(offset));
  $deleteBetween(line, start, offset);
  $insertSpans(line, start, [{ text: hasSpace ? text : `${text} `, formats: [] }]);
  $syncReferences(line);
  $placeCaret(line, start + text.length + 1);
  return true;
}

// ---- 「/」のメニュー ----

/** 行頭か空白のあとに打った「/」の中にカーソルがあるとき、そのあとに書いた文字。 */
export function $commandBeingTyped(): string | null {
  return $openCommand()?.typed ?? null;
}

function $openCommand() {
  const caret = $caret();
  if (!caret || $isCodeLineNode(caret.line)) return null;
  const before = $maskedText(caret.line).slice(0, caret.offset);
  const typed = before.match(/(?:^|[ \u3000])[/／]([^\s/／]*)$/)?.[1];
  return typed === undefined ? null : { ...caret, typed };
}

/** 選び終えた「/…」を消す。 */
export function $takeCommand(): boolean {
  const open = $openCommand();
  if (!open) return false;
  const start = open.offset - open.typed.length - 1;
  $deleteBetween(open.line, start, open.offset);
  $placeCaret(open.line, start);
  return true;
}

// ---- 画像 ----

/** カーソルの場所に、画像を入れる。 */
export function $insertImage(url: string): boolean {
  const text = imageText(url);
  const caret = $caret();
  if (!text || !caret || $isCodeLineNode(caret.line)) return false;
  const { line, offset } = caret;
  $insertSpans(line, offset, [{ text, formats: [] }]);
  $syncReferences(line);
  $placeCaret(line, offset + text.length);
  // カーソルが画像に触れている間は、記号も見える。画像だけの行なら、続きを書く次の行へ進む。
  if (line.getTextContent() !== text) return true;
  const next = line.getNextSibling();
  if ($isParagraphNode(next) && !next.getTextContentSize()) $placeCaret(next, 0);
  else $splitLine(line);
  return true;
}

/** カーソルのすぐ前に貼ったURLを、画像に変える。「[名前](」に続けて貼ったURLは、リンクの行き先なので変えない。 */
export function $turnIntoImage(url: string): boolean {
  const caret = $caret();
  if (!caret || !imageSource(url)) return false;
  const { line, offset } = caret;
  const start = offset - url.length;
  const text = $isCodeLineNode(line) ? '' : $maskedText(line);
  const isPlainUrl = scanReferences(text).some(
    (found) => found.target.kind === 'url' && found.start === start && found.end === offset,
  );
  if (!isPlainUrl || text.slice(0, start).endsWith('](')) return false;
  $deleteBetween(line, start, offset);
  $placeCaret(line, start);
  return $insertImage(url);
}

// ---- コピーと貼り付け ----

/** 選んだ範囲をMarkdownにする。1行の途中だけなら、行頭の記号は付けない。 */
export function $copyAsMarkdown(): string | null {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || selection.isCollapsed()) return null;
  const lines = $selectedLines();
  const [from, to] = selection.isBackward()
    ? [selection.focus, selection.anchor]
    : [selection.anchor, selection.focus];
  const [first, last] = [lines[0], lines.at(-1)];
  if (!first || !last) return null;
  const start = $offsetOf(from, first) ?? 0;
  const end = $offsetOf(to, last) ?? 0;

  if (lines.length === 1) {
    const line = $readLine(first, start, end);
    return line.kind === 'code'
      ? line.spans.map((span) => span.text).join('')
      : formatMarkdown([{ kind: 'text', indent: 0, spans: line.spans }]);
  }
  const read = lines.map((line, index) => {
    if (index === 0) return $readLine(line, start);
    return index === lines.length - 1 ? $readLine(line, 0, end) : $readLine(line);
  });
  // コードの中だけを選んだなら、囲みを付けずに中身だけを渡す。
  if (read.every((line) => line.kind === 'code')) {
    return read.map((line) => line.spans.map((span) => span.text).join('')).join('\n');
  }
  // 深い箇条書きだけを選んだときも、浅い段から始まるようにする。
  const shallowest = Math.min(...read.map((line) => line.indent));
  const shift = Math.max(0, shallowest - 1);
  return formatMarkdown(read.map((line) => ({ ...line, indent: line.indent - shift })));
}

/** Markdownとして読み、カーソルの場所に入れる。元からある文字は作り直さない。 */
export function $insertMarkdown(markdown: string): boolean {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return false;
  if (!selection.isCollapsed()) selection.removeText();
  const caret = $caret();
  if (!caret) return false;
  const { line, offset } = caret;

  const source = markdown.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  const base = line.getIndent();
  const parsed = $isCodeLineNode(line)
    ? source.split('\n').map((text) => codeLine(text, line.getLanguage()))
    : parseMarkdown(source).map((next) =>
        // 引用の中に貼ったふつうの文は、続きも引用にする。
        next.kind === 'text' && $isQuoteLineNode(line) ? { ...next, kind: 'quote' as const } : next,
      );
  const [head, ...rest] = parsed.map((next) => ({ ...next, indent: next.indent + base }));
  const tail = rest.pop();
  if (!head) return true;

  if (!tail) {
    const [placed, shift] = $mergeInto(line, offset, head);
    $placeCaret(placed, shift + lineText(head).length);
    return true;
  }
  // カーソルの後ろを次の行に分けてから、間に入れていく。
  const following = $splitLine(line);
  if (!following) return false;
  let [last] = $mergeInto(line, offset, head);
  for (const next of rest) {
    const node = $createLineNode(next);
    last.insertAfter(node);
    last = node;
  }
  const [placed] = $mergeInto(following, 0, tail);
  setIndent(placed, tail.indent);
  $placeCaret(placed, lineText(tail).length);
  return true;
}

const codeLine = (text: string, language: string): Line => ({
  kind: 'code',
  language,
  indent: 0,
  spans: [{ text, formats: [] }],
});

/** 空の行なら貼ったものの形（見出しやコード）ごと、そうでなければ文字だけを入れる。 */
function $mergeInto(line: ElementNode, offset: number, pasted: Line): [ElementNode, number] {
  const isSameKind =
    (pasted.kind === 'text' && $isParagraphNode(line)) ||
    (pasted.kind === 'quote' && $isQuoteLineNode(line));
  if (line.getTextContentSize() > 0 || isSameKind) {
    if (line.getTextContentSize() === 0) setIndent(line, pasted.indent);
    $insertSpans(line, offset, pasted.spans);
    $syncReferences(line);
    return [line, offset];
  }
  const node = $createLineNode(pasted);
  line.replace(node);
  return [node, 0];
}
