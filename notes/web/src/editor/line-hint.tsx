import { $caret, $readFactLine } from '@brainoid/notes-document';
import {
  $getRoot,
  $getSelection,
  $isParagraphNode,
  $isRangeSelection,
  type LexicalEditor,
  type LexicalNode,
  mergeRegister,
} from 'lexical';
import { useEffect, useState } from 'react';
import { caretPosition } from './note-editor.ts';

/**
 * カーソルのある行に出る案内。本文の文字ではない。
 * 空の行では、「/」を知らない人も、押せば同じ一覧が開く。欄に移せる行では、Enterで移ることを先に伝える。
 */
export function LineHint({ editor }: { editor: LexicalEditor }) {
  const [top, setTop] = useState<number | null>(null);
  const [end, setEnd] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    const root = editor.getRootElement();
    if (!root) return;
    const refresh = () => {
      setTop(findEmptyLine(editor, root));
      setEnd(findFactEnd(editor, root));
    };
    refresh();
    root.addEventListener('focus', refresh);
    root.addEventListener('blur', refresh);
    // 上の画像が見えると、行が下がる。
    root.addEventListener('load', refresh, true);
    const resize = new ResizeObserver(refresh);
    resize.observe(root);
    const stop = mergeRegister(
      editor.registerUpdateListener(refresh),
      editor.registerEditableListener(refresh),
    );
    return () => {
      stop();
      resize.disconnect();
      root.removeEventListener('load', refresh, true);
      root.removeEventListener('focus', refresh);
      root.removeEventListener('blur', refresh);
    };
  }, [editor]);

  if (end) {
    return (
      <span className="fact-hint" style={end}>
        Enterでプロパティの欄に移動
      </span>
    );
  }
  if (top === null) return null;
  const open = () =>
    editor.focus(() =>
      editor.update(() => {
        const selection = $getSelection();
        if ($isRangeSelection(selection)) selection.insertText('/');
      }),
    );
  return (
    <div className="line-hint" style={{ top }}>
      <span aria-hidden="true">入力するか、「/」で見出しや表を追加</span>
      <button
        type="button"
        className="quiet"
        aria-label="見出しや表などを挿入"
        onMouseDown={(event) => event.preventDefault()}
        onClick={open}
      >
        ＋
      </button>
    </div>
  );
}

/** カーソルのある空の行。だれも書いていないノートなら、カーソルがなくても最初の行。 */
function findEmptyLine(editor: LexicalEditor, root: HTMLElement): number | null {
  if (!editor.isEditable() || editor.isComposing()) return null;
  const hasFocus = root.ownerDocument.activeElement === root;
  const key = editor.getEditorState().read(() => {
    const line = hasFocus ? $caret()?.line : $onlyLine();
    const isPlain = $isParagraphNode(line) && line.getIndent() === 0;
    return isPlain && !line.getTextContentSize() ? line.getKey() : null;
  });
  return key ? (editor.getElementByKey(key)?.offsetTop ?? null) : null;
}

/** 案内の幅。行の残りに収まらなければ、文字に重ねずに、出さない。 */
const FACT_HINT_WIDTH = 140;

/** 「著者:: 〇〇」の行の終わりにカーソルがあるなら、その右の場所。 */
function findFactEnd(editor: LexicalEditor, root: HTMLElement) {
  const hasFocus = root.ownerDocument.activeElement === root;
  if (!hasFocus || !editor.isEditable() || editor.isComposing()) return null;
  const isMovable = editor.getEditorState().read(() => {
    const caret = $caret();
    if (!caret || caret.offset < caret.line.getTextContentSize()) return false;
    return $readFactLine(caret.line) !== null;
  });
  const { left, top } = caretPosition(root);
  return isMovable && left + FACT_HINT_WIDTH < root.clientWidth ? { left, top } : null;
}

function $onlyLine(): LexicalNode | null {
  const root = $getRoot();
  return root.getChildrenSize() === 1 ? root.getFirstChild() : null;
}
