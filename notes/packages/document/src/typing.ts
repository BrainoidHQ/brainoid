import { $createHeadingNode, $isHeadingNode } from '@lexical/rich-text';
import {
  $createParagraphNode,
  $getRoot,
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
  joinLines,
  type Line,
  lineText,
  rowLine,
  type Span,
  splitCells,
  textLine,
} from './lines.ts';
import { formatMarkdown, parseMarkdown, parseRow } from './markdown.ts';
import { isTableRule } from './markdown-rows.ts';
import {
  $createCodeLineNode,
  $createDividerLineNode,
  $createNumberLineNode,
  $createQuoteLineNode,
  $createTaskLineNode,
  $indentOf,
  $isCodeLineNode,
  $isDividerLineNode,
  $isNumberLineNode,
  $isQuoteLineNode,
  $isReferenceNode,
  $isTableCellNode,
  $isTableRowNode,
  $isTaskLineNode,
  $setIndentOf,
  type TableRowNode,
} from './nodes.ts';
import {
  $caret,
  $deleteBetween,
  $getSelectedRange,
  $leaves,
  $lines,
  $offsetOf,
  $placeCaret,
  $selectedBlocks,
  $selectedLines,
  $splitAt,
} from './positions.ts';
import { $maskedText, $syncReferences } from './reference-sync.ts';
import { readRelation, scanReferences } from './references.ts';
import {
  $fillCells,
  $keepApart,
  $moveCell,
  $onCellBackspace,
  $onCellEnter,
  $placeCaretAtEnd,
  $placeOfCell,
  $removeDivider,
  $removeSelection,
  $tableOf,
  $turnIntoTable,
} from './tables.ts';

/**
 * 打っている最中の決まり。画面に依存しないので、そのままテストできる。
 * trueを返したら、その操作は済んだという意味。falseなら、いつもの動きに任せる。
 */

const $isListLine = (line: ElementNode) => $isTaskLineNode(line) || $isNumberLineNode(line);

/** 行を、文字を残したまま、別の形に変える。 */
function $turnInto(line: ElementNode, next: ElementNode, indent = line.getIndent()): void {
  $setIndentOf(next, indent);
  line.replace(next, true);
  $syncReferences(next);
}

// 日本語入力のままの「＞」「１．」「［］」でもよい。
const NUMBER_MARK = /^([0-9０-９]{1,3})[.)．）]$/;
const TASK_MARK = /^[[［]([ \u3000xXｘＸ]?)[\]］]$/;
const LINE_MARKS = [/^$/, /^-$/, /^[>＞]$/, /^#{1,3}$/, NUMBER_MARK, TASK_MARK];

/** 行頭の空白は字下げ、「- 」は箇条書き、「1. 」は番号、「[] 」はチェックリスト、「> 」は引用、「# 」は見出しになる。 */
export function $onSpace(): boolean {
  const caret = $caret();
  if (!caret || $isCodeLineNode(caret.line) || $isTableCellNode(caret.line)) return false;
  const { line, offset } = caret;
  if ($isDividerLineNode(line)) return false;
  if (offset === 0) {
    $setIndentOf(line, line.getIndent() + 1);
    return true;
  }
  const before = line.getTextContent().slice(0, offset);
  if (!$isParagraphNode(line) || !LINE_MARKS.some((mark) => mark.test(before))) return false;
  $deleteBetween(line, 0, offset);
  if (before === '-') {
    $setIndentOf(line, line.getIndent() + 1);
    return true;
  }
  const [next, indent] = $createMarked(before.normalize('NFKC'), line.getIndent());
  $turnInto(line, next, indent);
  $placeCaret(next, 0);
  return true;
}

function $createMarked(mark: string, indent: number): [line: ElementNode, indent: number] {
  const [, number] = mark.match(NUMBER_MARK) ?? [];
  if (number) return [$createNumberLineNode(Number(number)), Math.max(1, indent)];
  const [task, check = ''] = mark.match(TASK_MARK) ?? [];
  if (task) return [$createTaskLineNode(/x/i.test(check)), Math.max(1, indent)];
  if (mark === '>') return [$createQuoteLineNode(), indent];
  return [$createHeadingNode(`h${mark.length as 1 | 2 | 3}`), 0];
}

/**
 * 行頭に打たれた空白を、あとから字下げに変える。日本語入力の全角の空白や、
 * スマートフォンのキーボードは、打つ前には捕まえられない。
 */
export function $convertTypedSpace(): boolean {
  const caret = $caret();
  if (!caret || $isCodeLineNode(caret.line) || $isTableCellNode(caret.line)) return false;
  const { line, offset } = caret;
  const before = line.getTextContent().slice(0, offset);
  const mark = before.slice(0, -1);
  if (!/[ \u3000]$/.test(before) || !LINE_MARKS.some((pattern) => pattern.test(mark))) return false;
  if (mark && !$isParagraphNode(line)) return false;
  $deleteBetween(line, offset - 1, offset);
  $placeCaret(line, offset - 1);
  return $onSpace();
}

export function $onEnter(): boolean {
  $removeSelection();
  const selection = $getSelection();
  const caret = $caret();
  if (!caret) return false;
  const { line, offset } = caret;
  const text = line.getTextContent();

  const cell = $placeOfCell(line);
  if (cell) {
    $onCellEnter(cell);
    return true;
  }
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

  if ($isParagraphNode(line) && offset === text.length && $finishMarks(line, text)) return true;

  // 空の引用でもう一度Enterを押したら、引用を終える。
  if (!text && $isQuoteLineNode(line)) {
    $toParagraph(line);
    return true;
  }
  // 空の箇条書きでEnterを押したら、1段戻る。
  if (!text && line.getIndent() > 0) {
    $stepBack(line);
    return true;
  }
  // 済んだ行の先頭で改行したら、上に空の行を足す。文字と一緒に、印も下へ動く。
  if (text && offset === 0 && $isTaskLineNode(line)) {
    const above = $createTaskLineNode();
    above.setIndent(line.getIndent());
    line.insertBefore(above);
    return true;
  }
  $splitLine(line);
  return true;
}

/** 「---」は区切り線に、「| 項目 | 値段 |」は表の見出しにする。 */
function $finishMarks(line: ElementNode, text: string): boolean {
  if (line.getIndent() === 0 && /^(?:-{3,}|\*{3,}|_{3,})$/.test(text)) {
    $deleteBetween(line, 0, text.length);
    $insertDivider();
    return true;
  }
  if (!/^\|(?:[^|]*[^|\s][^|]*\|){2,}$/.test(text) || isTableRule(text)) return false;
  const { spans } = $readLine(line);
  const markdown = formatMarkdown([{ kind: 'text', indent: 0, spans }]);
  $turnIntoTable(line, parseRow(markdown, { aligns: [], hasEdge: true }, line.getIndent()));
  return true;
}

/** カーソルのある行に、区切り線を入れて、次の行へ進む。行に文字があれば、その下に入れる。 */
export function $insertDivider(): boolean {
  const caret = $caret();
  if (!caret || $isTableCellNode(caret.line) || $isCodeLineNode(caret.line)) return false;
  const { line } = caret;
  const divider = $createDividerLineNode();
  if (line.getTextContentSize()) line.insertAfter(divider);
  else line.replace(divider);
  const next = divider.getNextSibling();
  if ($isParagraphNode(next) && !next.getTextContentSize()) {
    $placeCaret(next, 0);
    return true;
  }
  const below = $createParagraphNode();
  divider.insertAfter(below);
  $placeCaret(below, 0);
  return true;
}

/** 空の行を、1段戻す。上の段が番号やチェックリストなら、その続きにする。 */
function $stepBack(line: ElementNode): void {
  const indent = line.getIndent() - 1;
  let above = line.getPreviousSibling();
  while ($isElementNode(above) && $indentOf(above) > indent) above = above.getPreviousSibling();
  const isListed = indent > 0 && $isElementNode(above) && $indentOf(above) === indent;
  const next =
    isListed && $isNumberLineNode(above)
      ? $createNumberLineNode()
      : isListed && $isTaskLineNode(above)
        ? $createTaskLineNode()
        : $createParagraphNode();
  if (next.getType() === line.getType()) $setIndentOf(line, indent);
  else {
    $turnInto(line, next, indent);
    $placeCaret(next, 0);
  }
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
  if (!caret) return $removeAcross();
  if (caret.offset !== 0) return false;
  const { line } = caret;
  const cell = $placeOfCell(line);
  if (cell) {
    $onCellBackspace(cell);
    return true;
  }
  if (line.getIndent() > 0) {
    $shift(line, -1);
    return true;
  }
  if (
    $isHeadingNode(line) ||
    $isQuoteLineNode(line) ||
    $isDividerLineNode(line) ||
    ($isCodeLineNode(line) && !$isCodeLineNode(line.getPreviousSibling()))
  ) {
    $toParagraph(line);
    return true;
  }
  const before = line.getPreviousSibling();
  if ($isDividerLineNode(before)) {
    $removeDivider(before);
    return true;
  }
  return $isTableRowNode(before) && $leaveLine(line, before);
}

/** 後ろの文字を消す。行の終わりで押したときの、いつもと違うところだけ。 */
export function $onDelete(): boolean {
  const caret = $caret();
  if (!caret) return $removeAcross();
  const { line, offset } = caret;
  if (offset < line.getTextContentSize()) return false;
  if ($isTableCellNode(line)) return true;
  const next = line.getNextSibling();
  if ($isDividerLineNode(next)) {
    $removeDivider(next);
    return true;
  }
  return $isTableRowNode(next) && $leaveLine(line, next);
}

/** 表の隣の行は、表とはつなげられない。空なら消して、カーソルを表の中へ移す。 */
function $leaveLine(line: ElementNode, row: TableRowNode): boolean {
  const [above, below] = [line.getPreviousSibling(), line.getNextSibling()];
  const isBefore = row.is(below);
  if (isBefore) {
    if (line.getTextContentSize()) return true;
    const [first] = row.getCells();
    if (first) $placeCaret(first, 0);
  } else $placeCaretAtEnd(row);
  // 2つの表の間の行を消すと、1つの表になってしまう。
  const isBetween = $isTableRowNode(above) && $isTableRowNode(below);
  if (!line.getTextContentSize() && !isBetween) line.remove();
  return true;
}

/** 表のセルをまたいで選んだ範囲を消す。ほかの範囲なら、いつもの動きに任せる。 */
function $removeAcross(): boolean {
  const lines = $selectedLines();
  if (lines.length < 2 || !lines.some($isTableCellNode)) return false;
  $removeSelection();
  return true;
}

function $toParagraph(line: ElementNode): void {
  const paragraph = $createParagraphNode();
  $turnInto(line, paragraph);
  $placeCaret(paragraph, 0);
}

/** 字下げを1段変える。番号やチェックリストは、いちばん浅い段から戻すと、ふつうの行になる。 */
function $shift(line: ElementNode, by: 1 | -1): void {
  if ($isDividerLineNode(line)) return;
  const indent = $indentOf(line) + by;
  if (indent < 1 && $isListLine(line)) $turnInto(line, $createParagraphNode(), 0);
  else $setIndentOf(line, indent);
}

export function $onTab(outdent: boolean): boolean {
  const caret = $caret();
  const lines = $selectedLines();
  if (caret && $isCodeLineNode(caret.line) && !outdent) {
    const selection = $getSelection();
    if ($isRangeSelection(selection)) selection.insertText('  ');
    return true;
  }
  if (lines.length === 1 && $isTableCellNode(lines[0])) return $moveCell(outdent ? -1 : 1);
  for (const line of $selectedBlocks()) $shift(line, outdent ? -1 : 1);
  return true;
}

/**
 * 選んだ行を、まとめて1行ぶん上か下へ動かす。動くのは、またがれる側の1行だけ。
 * またいだ行の文字を返す。端にいて動けなければ空、行を選んでいなければnull。
 */
export function $moveLines(direction: 'up' | 'down'): string | null {
  const isUp = direction === 'up';
  let lines = $selectedBlocks();
  let neighbors = $beside(lines, isUp);
  // 表の中では、行の順番だけを入れ替える。表の外とは、表ごと入れ替える。
  const isInTable = lines.every($isTableRowNode) && neighbors.some($isTableRowNode);
  if (!isInTable) {
    lines = $withWholeTables(lines);
    neighbors = $withWholeTables($beside(lines, isUp));
  }
  const [first, last] = [lines[0], lines.at(-1)];
  if (!first || !last) return null;
  const [neighbor] = neighbors;
  if (!neighbor) return '';
  if (!isInTable) {
    const above = (isUp ? neighbor : first).getPreviousSibling();
    const below = (isUp ? last : (neighbors.at(-1) ?? last)).getNextSibling();
    const moved = isUp ? [...lines, ...neighbors] : [...neighbors, ...lines];
    // 間の行がなくなって、別々の表が1つになるなら、動かさない。
    const order = [above, ...moved, below];
    const isJoined = order.some((line, index) => {
      const next = order[index + 1];
      return $isTableRowNode(line) && $isTableRowNode(next) && !line.getNextSibling()?.is(next);
    });
    if (isJoined) return '';
  }
  // 選んだ行を動かすと、そこへ書いている人の入力が置き去りになる。隣の行を動かす。
  if (isUp) for (const line of neighbors.toReversed()) last.insertAfter(line);
  else for (const line of neighbors) first.insertBefore(line);
  return neighbor.getTextContent();
}

function $beside(lines: readonly ElementNode[], isAbove: boolean): ElementNode[] {
  const line = isAbove ? lines[0]?.getPreviousSibling() : lines.at(-1)?.getNextSibling();
  return $isElementNode(line) ? [line] : [];
}

const $withWholeTables = (lines: readonly ElementNode[]): ElementNode[] => [
  ...new Set(lines.flatMap((line) => ($isTableRowNode(line) ? $tableOf(line) : [line]))),
];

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
  if (line.getTextContent() !== text || $isTableCellNode(line)) return true;
  const next = line.getNextSibling();
  if ($isParagraphNode(next) && !next.getTextContentSize()) $placeCaret(next, 0);
  else $splitLine(line);
  return true;
}

/**
 * 選んだ範囲と置き換えて、画像を続けて入れる。本文にカーソルがなければ、終わりに入れる。
 * コードの中には入れられないので、falseを返す。
 */
export function $insertImages(urls: readonly string[]): boolean {
  $removeSelection();
  if (!$caret()) {
    const last = $getRoot().getLastChild();
    if (!$isParagraphNode(last) || last.getTextContentSize()) {
      $getRoot().append($createParagraphNode());
    }
    $getRoot().selectEnd();
  }
  return urls.every($insertImage);
}

/** 送れなかった画像を、本文から外す。画像だけの行は、行ごとなくす。 */
export function $removeImage(url: string): void {
  for (const reference of new Set(
    $getRoot()
      .getAllTextNodes()
      .map((node) => node.getParent()),
  )) {
    if (!$isReferenceNode(reference)) continue;
    const target = reference.getTarget();
    if (target?.kind !== 'image' || target.url !== url) continue;
    const line = reference.getParent();
    reference.remove();
    const isEmpty = $isParagraphNode(line) && !line.getTextContentSize();
    if (isEmpty && $getRoot().getChildrenSize() > 1) line.remove();
  }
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
  const range = $getSelectedRange();
  const lines = $selectedLines();
  const [first, last] = [lines[0], lines.at(-1)];
  if (!range || !first || !last) return null;
  const start = $offsetOf(range.from, first) ?? 0;
  const end = $offsetOf(range.to, last) ?? 0;

  if (lines.length === 1) {
    const line = $readLine(first, start, end);
    return line.kind === 'code'
      ? line.spans.map((span) => span.text).join('')
      : formatMarkdown([{ kind: 'text', indent: 0, spans: line.spans }]);
  }
  const $read = (line: ElementNode) =>
    $readLine(line, line.is(first) ? start : 0, line.is(last) ? end : Number.POSITIVE_INFINITY);
  const isSelected = (line: ElementNode) => lines.some((selected) => selected.is(line));
  const blocks = $selectedBlocks();
  const read = blocks.map((block): Line => {
    if (!$isTableRowNode(block)) return $read(block);
    // 1行の中だけなら、選んだセルだけ。何行かにまたがるなら、選んでいないセルを空にして、列をそろえる。
    const cells = block.getCells().filter((cell) => blocks.length > 1 || isSelected(cell));
    return rowLine(
      cells.map((cell) => (isSelected(cell) ? $read(cell).spans : [])),
      cells.map((cell) => cell.getAlign()),
      $indentOf(block),
    );
  });
  // コードの中だけを選んだなら、囲みを付けずに中身だけを渡す。
  if (read.every((line) => line.kind === 'code')) {
    return read.map((line) => line.spans.map((span) => span.text).join('')).join('\n');
  }
  // 深い箇条書きだけを選んだときも、浅い段から始まるようにする。
  const shallowest = Math.min(...read.map((line) => line.indent));
  const shift = Math.max(0, shallowest - (read.every((line) => line.kind === 'row') ? 0 : 1));
  return formatMarkdown(read.map((line) => ({ ...line, indent: line.indent - shift })));
}

/** Markdownとして読み、カーソルの場所に入れる。元からある文字は作り直さない。 */
export function $insertMarkdown(markdown: string): boolean {
  if (!$isRangeSelection($getSelection())) return false;
  $removeSelection();
  const caret = $caret();
  if (!caret) return false;
  const { line, offset } = caret;

  const source = markdown.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  if ($isTableCellNode(line)) {
    $insertIntoCell(line, offset, parseMarkdown(source));
    return true;
  }
  const base = line.getIndent();
  const parsed = $isCodeLineNode(line)
    ? source.split('\n').map((text) => codeLine(text, line.getLanguage()))
    : parseMarkdown(source).map((next) =>
        // 引用の中に貼ったふつうの文は、続きも引用にする。
        next.kind === 'text' && $isQuoteLineNode(line) ? { ...next, kind: 'quote' as const } : next,
      );
  // 表と区切り線は、文字のある行にはつなげない。前後の文字は、上と下の行に分ける。
  if (line.getTextContentSize() > 0 && standsAlone(parsed[0])) parsed.unshift(textLine(''));
  if (standsAlone(parsed.at(-1))) parsed.push(textLine(''));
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
  const first = last;
  for (const next of rest) {
    const node = $createLineNode(next);
    last.insertAfter(node);
    last = node;
  }
  const [placed] = $mergeInto(following, 0, tail);
  $setIndentOf(placed, tail.indent);
  $placeCaret(placed, lineText(tail).length);
  $keepApart(first.getPreviousSibling(), first);
  return true;
}

const standsAlone = (line: Line | undefined) => line?.kind === 'row' || line?.kind === 'divider';

/** セルに貼る。表なら、いまのセルから順に入れる。ほかの文章と、大きすぎる表は、1行につなげる。 */
function $insertIntoCell(cell: ElementNode, offset: number, parsed: readonly Line[]): void {
  const lines = parsed.filter((line) => lineText(line).trim());
  const place = $placeOfCell(cell);
  if (place && lines.length && lines.every((line) => line.kind === 'row')) {
    const grid = lines.map((line) => splitCells(line.spans));
    if ($fillCells(place, grid)) return;
  }
  const spans = joinLines(lines);
  $insertSpans(cell, offset, spans);
  $syncReferences(cell);
  $placeCaret(cell, offset + spans.reduce((size, span) => size + span.text.length, 0));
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
    if (line.getTextContentSize() === 0) $setIndentOf(line, pasted.indent);
    $insertSpans(line, offset, pasted.spans);
    $syncReferences(line);
    return [line, offset];
  }
  const node = $createLineNode(pasted);
  line.replace(node);
  return [node, 0];
}
