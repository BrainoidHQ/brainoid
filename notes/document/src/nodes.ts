import { HeadingNode } from '@lexical/rich-text';
import {
  $createParagraphNode,
  $getDocument,
  booleanValue,
  type EditorConfig,
  type ElementDOMSlot,
  ElementNode,
  enumValue,
  type Klass,
  type LexicalNode,
  nodeSchema,
  numberValue,
  ParagraphNode,
  setDOMUnmanaged,
  stringValue,
  TextNode,
  withField,
} from 'lexical';
import { type ReferenceTarget, scanReferences } from './references.ts';

// ノードの種類やフィールドを足す・消す・変えるときは、DOCUMENT_FORMATを上げること（手順はdocs/development.md）。

export const MAX_INDENT = 16;

const referenceSchema = nodeSchema<ReferenceNode>()({
  refId: withField(stringValue(), { field: '__refId' }),
});

/**
 * 参照の文字を包む印。`[[ノート]]` のような文字列そのものを子に持つ。
 *
 * 文字の上に重ねる書式として保存されるので、参照になっても文字は動かず、
 * 同時に書かれた文字が消えない。refIdは、隣り合う2つの参照が1つに
 * まとめられるのを防ぐためと、AIへの質問と返事の場所を指すためにある（replies.ts）。
 */
export class ReferenceNode extends ElementNode {
  /** @internal */
  __refId: string;

  override $config() {
    return this.config('reference', {
      extends: ElementNode,
      children: 'inline',
      inline: true,
      json: referenceSchema,
      mergeAdjacent: { by: ['refId'] },
    });
  }

  constructor(refId = '', key?: string) {
    super(key);
    this.__refId = refId;
  }

  getRefId(): string {
    return this.getLatest().__refId;
  }

  getTarget(): ReferenceTarget | null {
    return scanReferences(this.getTextContent())[0]?.target ?? null;
  }

  override createDOM(_config: EditorConfig): HTMLElement {
    const document = $getDocument();
    const element = document.createElement('a');
    // 画像やアイコンを置く場所。中身は画面側が入れるので、Lexicalには触らせない。
    const figure = document.createElement('span');
    figure.className = 'ref-figure';
    figure.contentEditable = 'false';
    setDOMUnmanaged(figure);
    const text = document.createElement('span');
    element.append(figure, text);
    this.describe(element);
    return element;
  }

  override updateDOM(_previous: this, element: HTMLElement): boolean {
    this.describe(element);
    return false;
  }

  override getDOMSlot(element: HTMLElement): ElementDOMSlot<HTMLElement> {
    const slot = super.getDOMSlot(element) as ElementDOMSlot<HTMLElement>;
    return slot.withElement(element.lastElementChild as HTMLElement);
  }

  private describe(element: HTMLElement): void {
    const target = this.getTarget();
    const editing = element.classList.contains('editing');
    element.className = `ref ref-${target?.kind ?? 'broken'}`;
    element.classList.toggle('editing', editing);
  }

  override canBeEmpty(): false {
    return false;
  }

  override isInline(): true {
    return true;
  }
}

export const $createReferenceNode = (refId = Math.random().toString(36).slice(2, 10)) =>
  new ReferenceNode(refId);

export const $isReferenceNode = (node: LexicalNode | null | undefined): node is ReferenceNode =>
  node instanceof ReferenceNode;

/** 参照の記号の部分。文字としては本文にあり、カーソルが外にある間だけ画面から隠す。 */
export class SyntaxNode extends TextNode {
  override $config() {
    return this.config('syntax', { extends: TextNode });
  }

  override createDOM(config: EditorConfig): HTMLElement {
    const element = super.createDOM(config);
    element.classList.add('syntax');
    return element;
  }

  override isTextEntity(): true {
    return true;
  }
}

export const $isSyntaxNode = (node: LexicalNode | null | undefined): node is SyntaxNode =>
  node instanceof SyntaxNode;

const codeLineSchema = nodeSchema<CodeLineNode>()({
  language: withField(stringValue(), { field: '__language' }),
});

/**
 * コードの1行。続いた行を、画面では1つの囲みとして見せる。
 * 囲み全体を1つの入れ物にすると、行の分割や結合が重なったときに文字が消えうる。
 */
export class CodeLineNode extends ElementNode {
  /** @internal */
  __language: string;

  override $config() {
    return this.config('code-line', {
      extends: ElementNode,
      children: 'inline',
      json: codeLineSchema,
    });
  }

  constructor(language = '', key?: string) {
    super(key);
    this.__language = language;
  }

  getLanguage(): string {
    return this.getLatest().__language;
  }

  setLanguage(language: string): this {
    const self = this.getWritable();
    self.__language = language;
    return self;
  }

  override createDOM(): HTMLElement {
    const element = $getDocument().createElement('div');
    element.className = 'code-line';
    element.dataset.language = this.__language;
    element.spellcheck = false;
    return element;
  }

  override updateDOM(previous: this, element: HTMLElement): boolean {
    if (previous.__language !== this.__language) element.dataset.language = this.__language;
    return false;
  }

  override insertNewAfter(_selection: unknown, restoreSelection = true): CodeLineNode {
    const line = $createCodeLineNode(this.getLanguage());
    line.setIndent(this.getIndent());
    this.insertAfter(line, restoreSelection);
    return line;
  }
}

export const $createCodeLineNode = (language = '') => new CodeLineNode(language);

export const $isCodeLineNode = (node: LexicalNode | null | undefined): node is CodeLineNode =>
  node instanceof CodeLineNode;

/** 引用の1行。続いた行を、画面では1つの引用として見せる。リンクも書式も使える。 */
export class QuoteLineNode extends ElementNode {
  override $config() {
    return this.config('quote-line', { extends: ElementNode, children: 'inline' });
  }

  override createDOM(): HTMLElement {
    const element = $getDocument().createElement('div');
    element.className = 'quote-line';
    return element;
  }

  override updateDOM(): boolean {
    return false;
  }

  override insertNewAfter(_selection: unknown, restoreSelection = true): QuoteLineNode {
    const line = $createQuoteLineNode();
    line.setIndent(this.getIndent());
    this.insertAfter(line, restoreSelection);
    return line;
  }
}

export const $createQuoteLineNode = () => new QuoteLineNode();

export const $isQuoteLineNode = (node: LexicalNode | null | undefined): node is QuoteLineNode =>
  node instanceof QuoteLineNode;

const taskLineSchema = nodeSchema<TaskLineNode>()({
  isDone: withField(booleanValue(), { field: '__isDone' }),
});

/** チェックリストの1行。印を付けても行は作り直さないので、同時に書かれた文字は動かない。 */
export class TaskLineNode extends ElementNode {
  /** @internal */
  __isDone: boolean;

  override $config() {
    return this.config('task-line', {
      extends: ElementNode,
      children: 'inline',
      json: taskLineSchema,
    });
  }

  constructor(isDone = false, key?: string) {
    super(key);
    this.__isDone = isDone;
  }

  isDone(): boolean {
    return this.getLatest().__isDone;
  }

  setDone(isDone: boolean): this {
    const self = this.getWritable();
    self.__isDone = isDone;
    return self;
  }

  override createDOM(): HTMLElement {
    const element = $getDocument().createElement('div');
    element.className = 'task-line';
    element.role = 'checkbox';
    element.ariaChecked = String(this.__isDone);
    return element;
  }

  override updateDOM(previous: this, element: HTMLElement): boolean {
    if (previous.__isDone !== this.__isDone) element.ariaChecked = String(this.__isDone);
    return false;
  }

  override insertNewAfter(_selection: unknown, restoreSelection = true): TaskLineNode {
    const line = $createTaskLineNode();
    line.setIndent(this.getIndent());
    this.insertAfter(line, restoreSelection);
    return line;
  }
}

export const $createTaskLineNode = (isDone = false) => new TaskLineNode(isDone);

export const $isTaskLineNode = (node: LexicalNode | null | undefined): node is TaskLineNode =>
  node instanceof TaskLineNode;

const numberLineSchema = nodeSchema<NumberLineNode>()({
  start: withField(numberValue(1), { field: '__start' }),
});

/**
 * 番号付きリストの1行。番号は並びから数えるので（numbers.ts）、間に行を足しても、ほかの行は変わらない。
 * startは、並びの先頭にあるときだけ使う、数え始めの番号。
 */
export class NumberLineNode extends ElementNode {
  /** @internal */
  __start: number;

  override $config() {
    return this.config('number-line', {
      extends: ElementNode,
      children: 'inline',
      json: numberLineSchema,
    });
  }

  constructor(start = 1, key?: string) {
    super(key);
    this.__start = start;
  }

  getStart(): number {
    return this.getLatest().__start;
  }

  override createDOM(): HTMLElement {
    const element = $getDocument().createElement('div');
    element.className = 'number-line';
    return element;
  }

  override updateDOM(): boolean {
    return false;
  }

  override insertNewAfter(_selection: unknown, restoreSelection = true): NumberLineNode {
    const line = $createNumberLineNode();
    line.setIndent(this.getIndent());
    this.insertAfter(line, restoreSelection);
    return line;
  }
}

export const $createNumberLineNode = (start = 1) => new NumberLineNode(start);

export const $isNumberLineNode = (node: LexicalNode | null | undefined): node is NumberLineNode =>
  node instanceof NumberLineNode;

/**
 * 区切り線。ふだんは空の行。
 * 線に変えるのと同時に書かれた文字は、この中に残る。読むときは、ふつうの行とみなす。
 */
export class DividerLineNode extends ElementNode {
  override $config() {
    return this.config('divider-line', { extends: ElementNode, children: 'inline' });
  }

  override createDOM(): HTMLElement {
    const element = $getDocument().createElement('div');
    element.className = 'divider-line';
    return element;
  }

  override updateDOM(): boolean {
    return false;
  }

  override insertNewAfter(_selection: unknown, restoreSelection = true): ParagraphNode {
    const line = $createParagraphNode();
    this.insertAfter(line, restoreSelection);
    return line;
  }
}

export const $createDividerLineNode = () => new DividerLineNode();

export const $isDividerLineNode = (node: LexicalNode | null | undefined): node is DividerLineNode =>
  node instanceof DividerLineNode;

/** セルの文字の寄せ方。noneなら、決めていない。 */
export const ALIGNS = ['none', 'left', 'center', 'right'] as const;
export type Align = (typeof ALIGNS)[number];

const tableCellSchema = nodeSchema<TableCellNode>()({
  align: withField(enumValue(ALIGNS), { field: '__align' }),
  depth: withField(numberValue(0), { field: '__depth' }),
});

/** 表のセル。ふつうの行と同じように保存されるので、同時に書いても、行や列を足しても、文字は消えない。 */
export class TableCellNode extends ElementNode {
  /** @internal */
  __align: Align;
  /** @internal */
  __depth: number;

  override $config() {
    return this.config('table-cell', {
      extends: ElementNode,
      children: 'inline',
      json: tableCellSchema,
    });
  }

  constructor(align: Align = 'none', depth = 0, key?: string) {
    super(key);
    this.__align = align;
    this.__depth = depth;
  }

  getAlign(): Align {
    return this.getLatest().__align;
  }

  setAlign(align: Align): this {
    const self = this.getWritable();
    self.__align = align;
    return self;
  }

  /** 表の字下げの深さ。行には保存できないので、セルが1つずつ持つ。 */
  getDepth(): number {
    return this.getLatest().__depth;
  }

  setDepth(depth: number): this {
    const self = this.getWritable();
    self.__depth = depth;
    return self;
  }

  override createDOM(): HTMLElement {
    const element = $getDocument().createElement('div');
    element.className = 'table-cell';
    element.dataset.align = this.__align;
    return element;
  }

  override updateDOM(previous: this, element: HTMLElement): boolean {
    if (previous.__align !== this.__align) element.dataset.align = this.__align;
    return false;
  }

  override canIndent(): false {
    return false;
  }
}

export const $createTableCellNode = (align: Align = 'none', depth = 0) =>
  new TableCellNode(align, depth);

export const $isTableCellNode = (node: LexicalNode | null | undefined): node is TableCellNode =>
  node instanceof TableCellNode;

const tableRowSchema = nodeSchema<TableRowNode>()({
  rowId: withField(stringValue(), { field: '__rowId' }),
});

/**
 * 表の1行。続いた行を、画面では1つの表として見せる。最初の行が見出しになる。
 *
 * 行そのものは保存されず、「このセルは、どの行のものか」としてセルに付く。rowIdは、
 * 隣り合う2つの行が1つにまとめられるのを防ぐためにある。
 */
export class TableRowNode extends ElementNode {
  /** @internal */
  __rowId: string;

  override $config() {
    return this.config('table-row', {
      extends: ElementNode,
      children: [TableCellNode],
      json: tableRowSchema,
      mergeAdjacent: { by: ['rowId'] },
    });
  }

  constructor(rowId = '', key?: string) {
    super(key);
    this.__rowId = rowId;
  }

  getCells(): TableCellNode[] {
    return this.getChildren().filter($isTableCellNode);
  }

  // getIndentとsetIndentは上書きしない。@lexical/y が、行を作り直すときに使う。
  getDepth(): number {
    return this.getCells()[0]?.getDepth() ?? 0;
  }

  setDepth(depth: number): void {
    for (const cell of this.getCells()) if (cell.getDepth() !== depth) cell.setDepth(depth);
  }

  override createDOM(): HTMLElement {
    const element = $getDocument().createElement('div');
    element.className = 'table-row';
    element.style.setProperty('--depth', String(this.getDepth()));
    return element;
  }

  override updateDOM(_previous: this, element: HTMLElement): boolean {
    element.style.setProperty('--depth', String(this.getDepth()));
    return false;
  }

  override canBeEmpty(): false {
    return false;
  }
}

export const $createTableRowNode = (rowId = Math.random().toString(36).slice(2, 10)) =>
  new TableRowNode(rowId);

export const $isTableRowNode = (node: LexicalNode | null | undefined): node is TableRowNode =>
  node instanceof TableRowNode;

/** 行の字下げの深さ。 */
export const $indentOf = (line: ElementNode): number =>
  $isTableRowNode(line) ? line.getDepth() : line.getIndent();

export function $setIndentOf(line: ElementNode, indent: number): void {
  const next = Math.max(0, Math.min(MAX_INDENT, indent));
  if ($isTableRowNode(line)) line.setDepth(next);
  else line.setIndent(next);
}

/**
 * 本文は「平らな行」の並びで、階層は各行の字下げの値だけで表す。
 *
 * 入れ子のリストにすると、字下げと入力が重なったときに行の作り直しが起き、
 * 相手の入力が消える（test/convergence.test.ts で確かめている性質）。表だけは、行の中にセルが並ぶが、
 * 保存するときは、セルも平らに並ぶ。
 * ブラウザ・同期・AIは、必ずこの同じ定義で本文を読み書きする。
 */
export const documentNodes: ReadonlyArray<Klass<LexicalNode>> = [
  ParagraphNode,
  HeadingNode,
  CodeLineNode,
  QuoteLineNode,
  TaskLineNode,
  NumberLineNode,
  DividerLineNode,
  TableRowNode,
  TableCellNode,
  TextNode,
  ReferenceNode,
  SyntaxNode,
];
