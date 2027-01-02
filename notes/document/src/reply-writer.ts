import { DOCUMENT_FORMAT } from '@brainoid/notes-contract';
import { AI_NAME } from '@brainoid/shared-contract';
import { createYBinding } from '@lexical/y';
import { createYDoc } from '@lexical/y/server';
import * as Y from '@y/y';
import {
  $createTextNode,
  $getNodeByKey,
  $isElementNode,
  createEditor,
  type ElementNode,
  type LexicalEditor,
  type NodeKey,
  type TextNode,
} from 'lexical';
import { withoutFigures, withoutLinks } from './agents.ts';
import {
  $createLineNode,
  $createSpanNodes,
  joinSpans,
  type RowLine,
  rowLine,
  type Span,
  splitCells,
  textLine,
} from './lines.ts';
import { MarkdownStream, type StreamStep } from './markdown-stream.ts';
import {
  $createReferenceNode,
  $indentOf,
  $isCodeLineNode,
  $isReferenceNode,
  $isTableRowNode,
  documentNodes,
  MAX_INDENT,
  SyntaxNode,
} from './nodes.ts';
import { $blockOf, $caret, $leaves, $placeCaret, $splitAt } from './positions.ts';
import { $maskedText, $syncReferences, registerReferences } from './reference-sync.ts';
import { iconLink, type ReferenceTarget, scanReferences } from './references.ts';
import { $addresseeOf, $endOfBlock, $findReference, addresseeOf, replyMark } from './replies.ts';
import { type Bytes, InvalidUpdateError } from './server.ts';

type IsUnwanted = (target: ReferenceTarget) => boolean;

const OTHERS = 'others';
/** 自分の書いた文字のすぐ後ろにいるかを、確かめるための長さ。 */
const TAIL = 6;

/**
 * 返事を書く、画面のない参加者。人と同じ仕組みでつながり、人と同じように打つ。
 *
 * することは、自分の行に文字を足すことだけ。直しも消しもしないので、
 * 途中で人が同じ行に書いても、どちらの文字も残る。
 */
export class ReplyWriter {
  private readonly doc;
  private readonly editor: LexicalEditor;
  private readonly binding;
  private readonly stream = new MarkdownStream();
  private readonly mark: string;
  private readonly isUnwanted: IsUnwanted;
  private own: Bytes[] = [];
  private problem: Error | null = null;
  /** いま書いている行。 */
  private line: NodeKey = '';
  /** いま書いている行に、最後に書いた文字。 */
  private tail = '';
  /** 返事の最初の行の字下げ。 */
  private indent = 0;
  private isFirstLine = true;
  private hasText = false;
  private isInTable = false;

  /** isUnwantedに当てはまる行き先のリンクは、文字だけにして書く。 */
  constructor(state: Bytes, replyId: string, isUnwanted: IsUnwanted = () => false) {
    this.mark = replyMark(replyId);
    this.isUnwanted = isUnwanted;
    this.doc = createYDoc(state);
    this.doc.clientID = pickAuthorId((id) => this.doc.store.getClock(id) > 0);
    this.doc.on('update', (update: Bytes, origin: unknown) => {
      if (origin !== OTHERS) this.own.push(update);
    });
    this.editor = createEditor({
      namespace: 'reply',
      nodes: [...documentNodes],
      onError: (error) => {
        this.problem ??= error;
      },
    });
    registerReferences(this.editor);
    this.binding = createYBinding(this.editor, {
      doc: this.doc,
      schemaVersion: DOCUMENT_FORMAT,
      synced: true,
      history: false,
      onStatus: (status) => {
        if (status.kind === 'readonly') this.problem ??= new Error('この本文には書き込めません');
      },
    });
  }

  dispose(): void {
    this.binding.dispose();
    this.doc.destroy();
  }

  /** ほかの人の更新を取り込む。自分の更新が戻ってきても、何も起きない。 */
  async receive(updates: readonly Bytes[]): Promise<void> {
    for (const update of updates) Y.applyUpdate(this.doc, update, OTHERS);
    if (this.doc.store.pendingStructs || this.doc.store.pendingDs) {
      throw new InvalidUpdateError('前提になる更新が届いていません');
    }
    await this.settle();
  }

  /** 前の呼び出しからあとに、自分が書いた分。保存して、ほかの人に配る。 */
  take(): Bytes | null {
    const own = this.own;
    this.own = [];
    if (this.problem) throw this.problem;
    if (!own.length) return null;
    return own.length === 1 ? (own[0] as Bytes) : (Y.mergeUpdates(own) as Bytes);
  }

  // ---- 書く ----

  /** 質問の下に、返事の最初の行を置く。前に置いたものがあれば、それを使う。質問が消えていたらfalse。 */
  async begin(questionId: string): Promise<boolean> {
    let isReady = false;
    await this.edit(() => {
      const left = $findReference(this.mark);
      if (left) {
        this.indent = $indentOf(left.line);
        this.$moveTo(left.line);
        isReady = true;
        return;
      }
      const question = $findReference(questionId);
      if (!question || !$addresseeOf(question.node)) return;
      this.indent = Math.min(MAX_INDENT, $indentOf(question.line) + 1);
      const line = $createLineNode(textLine('', this.indent));
      const icon = $createReferenceNode(this.mark);
      line.append(icon.append(new SyntaxNode(iconLink(AI_NAME))));
      $endOfBlock(question.line).insertAfter(line);
      this.$moveTo(line);
      isReady = true;
    });
    return isReady;
  }

  write(chunk: string): Promise<void> {
    return this.follow(this.stream.push(chunk));
  }

  end(): Promise<void> {
    return this.follow(this.stream.end());
  }

  private async follow(steps: readonly StreamStep[]): Promise<void> {
    if (!steps.length) return;
    await this.edit(() => {
      for (const step of steps) {
        if (step.type === 'text') this.$write(step.spans);
        else this.$startLine(step.line);
      }
    });
  }

  private $startLine(line: (StreamStep & { type: 'line' })['line']): void {
    const isAfterTable = this.isInTable;
    this.isInTable = line.kind === 'row';
    if (line.kind === 'row') {
      this.$startRow(line);
      return;
    }
    const spans = line.kind === 'code' ? line.spans : this.harmless(line.spans, true);
    // 何もない行は出さない。表の次の空の行だけは、続く表と1つにつながらないために要る。
    if (!spans.length && !isAfterTable && !['code', 'divider'].includes(line.kind)) return;
    const { isFirstLine } = this;
    this.isFirstLine = false;
    if (isFirstLine && line.kind === 'text' && line.indent === 0) {
      this.$write([{ text: ' ', formats: [] }, ...spans]);
      return;
    }
    const indent = Math.min(MAX_INDENT, this.indent + line.indent);
    const next = $createLineNode({ ...line, indent, spans: [] });
    const place = this.$place();
    if (!place) return;
    $blockOf(place.line).insertAfter(next);
    this.$moveTo(next);
    this.$write(spans);
  }

  /** 表は、1行ずつ、そろってから書く。 */
  private $startRow({ spans, aligns, indent }: RowLine): void {
    this.isFirstLine = false;
    const place = this.$place();
    if (!place) return;
    const cells = splitCells(spans).map((own) => this.harmless(own, true));
    const row = $createLineNode(rowLine(cells, aligns, Math.min(MAX_INDENT, this.indent + indent)));
    $blockOf(place.line).insertAfter(row);
    if (!$isTableRowNode(row)) return;
    for (const cell of row.getCells()) {
      this.$breakFigures(cell, 0, cell.getTextContentSize());
      $syncReferences(cell);
      this.$moveTo(cell);
    }
    if (cells.some((own) => own.some(({ text }) => text.trim()))) this.hasText = true;
  }

  private $write(source: readonly Span[]): void {
    const isCode = $isCodeLineNode($getNodeByKey(this.line));
    const spans = isCode ? source : this.harmless(source, false);
    const text = spans.map((span) => span.text).join('');
    if (!text) return;
    const place = this.$place();
    if (!place) return;
    const { line, offset } = place;
    $insertAt(line, offset, $createSpanNodes(spans));
    const added = isCode ? 0 : this.$breakFigures(line, offset, offset + text.length);
    $syncReferences(line);
    this.$moveTo(line, offset + text.length + added);
    this.tail = (this.tail + text).slice(-TAIL);
    if (text.trim()) this.hasText = true;
  }

  /** 返事に入れない書き方を外す。本文にある前の返事をまねて、自分のアイコンから書き始めることもある。 */
  private harmless(source: readonly Span[], isStart: boolean): Span[] {
    const line = textLine('', 0);
    const [cleaned = line] = withoutLinks(
      [{ ...line, spans: withoutFigures(source) }],
      this.isUnwanted,
      'links',
    );
    const [first, ...rest] = cleaned.spans;
    if (!isStart || !first || first.formats.length) return cleaned.spans;
    return joinSpans([{ ...first, text: first.text.trimStart() }, ...rest]);
  }

  /**
   * 書き足した文字が、前後の文字とつながって画像、アイコン、AIへのメンション、書かせないリンクになるなら、
   * 間に空白を入れて崩す。`!**[図](…)**` のように、書式で分けて書かれても通さない。入れた文字の数を返す。
   */
  private $breakFigures(line: ElementNode, from: number, to: number): number {
    const text = $maskedText(line);
    const places = scanReferences(text).flatMap(({ target, start, end }) => {
      if (start >= to || end <= from) return [];
      if (target.kind === 'url' && this.isUnwanted(target)) {
        return [start + text.slice(start).search(/https?:|\/files\//) + 1];
      }
      const isFigure =
        target.kind === 'image' || target.kind === 'icon' || addresseeOf(target) !== null;
      return isFigure ? [start + 1] : [];
    });
    for (const at of places.reverse()) $insertAt(line, at, [$createTextNode(' ')]);
    return places.length;
  }

  private $moveTo(line: ElementNode, offset = line.getTextContentSize()): void {
    if (line.getKey() !== this.line) this.tail = '';
    this.line = line.getKey();
    $placeCaret(line, offset);
  }

  /**
   * 続きを書く場所。カーソルは、ほかの人の編集に合わせて動いている。
   * 自分の行が消されていたら、返事の終わりに続ける。返事ごと消されていたら、もう書かない。
   */
  private $place(): { line: ElementNode; offset: number } | null {
    const caret = $caret();
    if (caret) {
      const before = caret.line.getTextContent().slice(0, caret.offset);
      if (this.tail ? before.endsWith(this.tail) : caret.line.getKey() === this.line) return caret;
    }
    const line = $getNodeByKey(this.line);
    if ($isElementNode(line) && line.isAttached()) {
      return { line, offset: line.getTextContentSize() };
    }
    const reply = $findReference(this.mark);
    if (!reply) return null;
    const next = $createLineNode(textLine('', this.indent));
    this.$lastLine(reply.line).insertAfter(next);
    this.$moveTo(next);
    return { line: next, offset: 0 };
  }

  /** 返事の最初の行から続く、同じかそれより深い行の、最後の行。 */
  private $lastLine(first: ElementNode): ElementNode {
    let last = first;
    for (let next = first.getNextSibling(); $isElementNode(next); next = next.getNextSibling()) {
      if ($indentOf(next) < $indentOf(first)) break;
      last = next;
    }
    return last;
  }

  // ---- 途中で変わったこと ----

  /** いま書いている場所。人のカーソルと同じ形で、ほかの人の画面に出せる。 */
  cursor(): unknown {
    return this.binding.getCursor();
  }

  /** 返事の先頭が消された。もう要らない、という合図として読む。 */
  isRemoved(): boolean {
    return this.look(() => $findReference(this.mark) === null);
  }

  /** 返事の行に、アイコン以外の文字があるか。前の回が書きかけた返事かもしれない。 */
  hasStarted(): boolean {
    if (this.hasText) return true;
    return this.look(() => {
      const reply = $findReference(this.mark);
      return !!reply && reply.line.getTextContent().trim() !== reply.node.getTextContent();
    });
  }

  /** 何も書けずに終わった。だれも触っていなければ、置いた行を片付ける。 */
  async withdraw(): Promise<void> {
    if (this.hasStarted()) return;
    await this.edit(() => $findReference(this.mark)?.line.remove());
  }

  // ---- 編集の土台 ----

  private async edit($change: () => void): Promise<void> {
    this.editor.update($change, { discrete: true });
    await this.settle();
  }

  /** 本文を読む。 */
  look<T>($read: () => T): T {
    return this.editor.getEditorState().read($read, { editor: this.editor });
  }

  /** 取り込みと書き込みは、いまの処理が終わったあとに進む。 */
  private async settle(): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (this.problem) throw this.problem;
  }
}

/**
 * 返事を書く人の番号。画面の人の番号（53ビットの乱数）より、必ずと言ってよいほど小さくなる。
 *
 * 質問のすぐ下の空の行に人が打ち始めたのと、AIがその手前に返事の行を足すのが重なると、
 * どちらを先に並べるかは番号の小さいほうで決まる。人が先だと、人の文字がAIの行に入ってしまう。
 */
function pickAuthorId(isUsed: (id: number) => boolean): number {
  for (;;) {
    const [high = 0, low = 0] = crypto.getRandomValues(new Uint32Array(2));
    const id = (high % 2 ** 8) * 2 ** 32 + low;
    if (id > 0 && !isUsed(id)) return id;
  }
}

function $insertAt(line: ElementNode, offset: number, nodes: readonly TextNode[]): void {
  $splitAt(line, offset);
  const before = $leaves(line).findLast((leaf) => leaf.end <= offset && leaf.start < leaf.end);
  if (!before) {
    line.splice(0, 0, [...nodes]);
    return;
  }
  const parent = before.node.getParent();
  let previous = $isReferenceNode(parent) ? parent : before.node;
  for (const node of nodes) previous = previous.insertAfter(node);
}
