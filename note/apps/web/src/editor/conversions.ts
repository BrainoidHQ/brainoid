import { $caret, $convertTypedSpace } from '@brainoid/document';
import type { YCollabBinding } from '@lexical/y';
import {
  $addUpdateTag,
  $getNodeByKey,
  COLLABORATION_TAG,
  type EditorState,
  HISTORIC_TAG,
  type LexicalEditor,
  PASTE_TAG,
} from 'lexical';

/** 変換した更新の目印。 */
const CONVERSION_TAG = 'brainoid-conversion';

/**
 * 自分が行頭に打った空白を、打った直後に字下げや見出しへ変える。
 * 文字の書式は、打った記号からは変えない。選んで付ける（format-bar.tsx）。
 */
export function registerConversions(editor: LexicalEditor, collab: YCollabBinding): () => void {
  return editor.registerUpdateListener(({ tags, dirtyLeaves, editorState, prevEditorState }) => {
    if (tags.has(CONVERSION_TAG)) return;
    if (dirtyLeaves.size === 0 || editor.isComposing()) return;
    const isOwnTyping = ![COLLABORATION_TAG, HISTORIC_TAG, PASTE_TAG].some((tag) => tags.has(tag));
    if (!isOwnTyping) return;
    const before = $typedBefore(editorState, prevEditorState);
    if (!before || !/^\S*[ \u3000]$/.test(before)) return;
    // 元に戻すと、まず変換だけが戻り、打った文字が見える。
    collab.binding.undoManager?.stopCapturing();
    editor.update(
      () => {
        $addUpdateTag(CONVERSION_TAG);
        $convertTypedSpace();
      },
      { discrete: true },
    );
  });
}

/** 文字が増えたときだけ、その行のカーソルまでの文字を返す。消したときには変換しない。 */
function $typedBefore(state: EditorState, previous: EditorState): string | null {
  const now = state.read(() => {
    const caret = $caret();
    return (
      caret && {
        key: caret.line.getKey(),
        size: caret.line.getTextContentSize(),
        before: caret.line.getTextContent().slice(0, caret.offset),
      }
    );
  });
  if (!now) return null;
  const size = previous.read(() => $getNodeByKey(now.key)?.getTextContentSize() ?? 0);
  return now.size > size ? now.before : null;
}
