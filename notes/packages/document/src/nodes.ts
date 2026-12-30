import { HeadingNode } from '@lexical/rich-text';
import {
  $getDocument,
  type EditorConfig,
  type ElementDOMSlot,
  ElementNode,
  type Klass,
  type LexicalNode,
  nodeSchema,
  ParagraphNode,
  setDOMUnmanaged,
  stringValue,
  TextNode,
  withField,
} from 'lexical';
import { type ReferenceTarget, scanReferences } from './references.ts';

/**
 * 本文の構造の版。ノードの種類やフィールドを足す・消す・変えるときに1つ上げる。
 *
 * 文書には「書き込んだ中で最も新しい版」が記録され、それより古い版のクライアントは
 * 読み取り専用で開く。古い画面が新しい本文を壊さないための仕組みなので、
 * リリースごとではなく、構造が変わったときだけ上げること。
 */
export const SCHEMA_VERSION = 1;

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

/**
 * 本文は「平らな行」の並びで、階層は各行の字下げの値だけで表す。
 *
 * 入れ子のリストにすると、字下げと入力が重なったときに行の作り直しが起き、
 * 相手の入力が消える（test/convergence.test.ts で確かめている性質）。
 * ブラウザ・同期・AIは、必ずこの同じ定義で本文を読み書きする。
 */
export const documentNodes: ReadonlyArray<Klass<LexicalNode>> = [
  ParagraphNode,
  HeadingNode,
  CodeLineNode,
  QuoteLineNode,
  TextNode,
  ReferenceNode,
  SyntaxNode,
];
