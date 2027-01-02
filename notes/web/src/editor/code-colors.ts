import {
  $codeBlocks,
  $codeText,
  $isCodeLineNode,
  type CodeLineNode,
} from '@brainoid/notes-document';
import {
  $getNodeByKey,
  $isTextNode,
  getDOMTextNode,
  type LexicalEditor,
  type NodeKey,
} from 'lexical';
import {
  type CodeToken,
  loadTokenizer,
  TOKEN_KINDS,
  type Tokenize,
  type TokenKind,
} from '../parts/code-tokens.ts';

interface Painted {
  /** 言語と、行の並び。どちらかが変われば、文字が同じでも塗り直す。 */
  shape: string;
  ranges: { kind: TokenKind; range: Range }[];
}

/**
 * コードブロックを、言語に合わせて色分けする。ブラウザの塗り分けの機能を使うので、本文にもHTMLにも
 * 何も足さない。この機能がない古いブラウザでは、1色で見える。
 */
export function registerCodeColors(editor: LexicalEditor): () => void {
  if (typeof CSS === 'undefined' || !('highlights' in CSS)) return () => {};
  const layers = new Map(TOKEN_KINDS.map((kind) => [kind, layerOf(kind)]));
  /** 鍵は、ブロックの最初の行。 */
  const painted = new Map<NodeKey, Painted>();
  let tokenize: Tokenize | null = null;
  let isDisposed = false;

  const erase = (key: NodeKey) => {
    for (const { kind, range } of painted.get(key)?.ranges ?? []) layers.get(kind)?.delete(range);
    painted.delete(key);
  };
  const $paint = (block: readonly CodeLineNode[], shape: string) => {
    const [first] = block;
    if (!first || !tokenize) return;
    const ranges = rangesOf(editor, block, tokenize($codeText(block), first.getLanguage()));
    for (const { kind, range } of ranges) layers.get(kind)?.add(range);
    painted.set(first.getKey(), { shape, ranges });
  };
  const $refresh = (isDirty: (key: NodeKey) => boolean) => {
    const blocks = $codeBlocks();
    if (blocks.some(([line]) => line?.getLanguage()) && !tokenize) void load();
    const shown = new Set(blocks.map(([line]) => line?.getKey()));
    for (const key of [...painted.keys()]) if (!shown.has(key)) erase(key);
    for (const block of blocks) {
      const keys = block.map((line) => line.getKey());
      const [key = ''] = keys;
      const shape = [block[0]?.getLanguage(), ...keys].join(' ');
      if (painted.get(key)?.shape === shape && !keys.some(isDirty)) continue;
      erase(key);
      $paint(block, shape);
    }
  };
  const load = async () => {
    const loaded = await loadTokenizer();
    if (!loaded || tokenize || isDisposed) return;
    tokenize = loaded;
    editor.getEditorState().read(() => $refresh(() => true));
  };

  const stop = editor.registerUpdateListener(({ dirtyElements, editorState }) => {
    editorState.read(() => {
      const keys = [...dirtyElements.keys()];
      const isTouched = painted.size > 0 || keys.some((key) => $isCodeLineNode($getNodeByKey(key)));
      if (isTouched) $refresh((key) => dirtyElements.has(key));
    });
  });
  return () => {
    isDisposed = true;
    stop();
    for (const key of [...painted.keys()]) erase(key);
  };
}

/** 種類ごとに1つの層を、開いているすべての本文で使う。色は、styles.cssで決める。 */
function layerOf(kind: TokenKind): Highlight {
  const name = `code-${kind}`;
  const layer = CSS.highlights.get(name) ?? new Highlight();
  CSS.highlights.set(name, layer);
  return layer;
}

/** ブロックの中の位置を、画面の文字の範囲に直す。行をまたぐもの（長いコメントなど）は、行ごとに分ける。 */
function rangesOf(
  editor: LexicalEditor,
  block: readonly CodeLineNode[],
  tokens: readonly CodeToken[],
): Painted['ranges'] {
  const ranges: Painted['ranges'] = [];
  let next = 0;
  let at = 0;
  for (const line of block) {
    for (const node of line.getAllTextNodes()) {
      const start = at;
      at += node.getTextContentSize();
      const element = $isTextNode(node) ? editor.getElementByKey(node.getKey()) : null;
      const text = element && getDOMTextNode(element);
      while (tokens[next] && (tokens[next]?.end ?? 0) <= start) next++;
      for (let i = next; text && (tokens[i]?.start ?? at) < at; i++) {
        const token = tokens[i] as CodeToken;
        const range = new Range();
        range.setStart(text, Math.min(text.length, Math.max(0, token.start - start)));
        range.setEnd(text, Math.min(text.length, token.end - start));
        ranges.push({ kind: token.kind, range });
      }
    }
    // 改行の分。
    at++;
  }
  return ranges;
}
