import { $caret } from '@brainoid/document';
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

/** 空の行に出る案内。「/」を知らない人も、押せば同じ一覧が開く。本文の文字ではない。 */
export function LineHint({ editor }: { editor: LexicalEditor }) {
  const [top, setTop] = useState<number | null>(null);

  useEffect(() => {
    const root = editor.getRootElement();
    if (!root) return;
    const refresh = () => setTop(findEmptyLine(editor, root));
    refresh();
    root.addEventListener('focus', refresh);
    root.addEventListener('blur', refresh);
    const stop = mergeRegister(
      editor.registerUpdateListener(refresh),
      editor.registerEditableListener(refresh),
    );
    return () => {
      stop();
      root.removeEventListener('focus', refresh);
      root.removeEventListener('blur', refresh);
    };
  }, [editor]);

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
      <span aria-hidden="true">文字を書く。「/」で見出しや引用</span>
      <button
        type="button"
        className="quiet"
        aria-label="見出しや引用などを入れる"
        onMouseDown={(event) => event.preventDefault()}
        onClick={open}
      >
        ＋
      </button>
    </div>
  );
}

/** カーソルのある空の行。だれも書いていないページなら、カーソルがなくても最初の行。 */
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

function $onlyLine(): LexicalNode | null {
  const root = $getRoot();
  return root.getChildrenSize() === 1 ? root.getFirstChild() : null;
}
