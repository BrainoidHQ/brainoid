import {
  $caret,
  $convertTypedMarkup,
  $convertTypedSpace,
  $revertTypedMarkup,
  type TypedMarkup,
} from '@brainoid/document';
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

/** 変換した更新と、それを戻した更新の目印。 */
const CONVERSION_TAG = 'brainoid-conversion';

/** 自分が打った記号だけを、打った直後に書式へ変える。 */
export function registerConversions(
  editor: LexicalEditor,
  collab: YCollabBinding,
): {
  $revert: () => boolean;
  dispose: () => void;
} {
  let typed: TypedMarkup | null = null;

  const dispose = editor.registerUpdateListener(
    ({ tags, dirtyLeaves, editorState, prevEditorState }) => {
      if (tags.has(CONVERSION_TAG)) return;
      if (dirtyLeaves.size === 0 || editor.isComposing()) return;
      const isOwnTyping = ![COLLABORATION_TAG, HISTORIC_TAG, PASTE_TAG].some((tag) =>
        tags.has(tag),
      );
      if (!isOwnTyping) return;
      typed = null;
      const before = $typedBefore(editorState, prevEditorState);
      if (!before || !/[*`~ \u3000]$/.test(before)) return;
      // 元に戻すと、まず変換だけが戻り、打った記号が見える。
      collab.binding.undoManager?.stopCapturing();
      editor.update(
        () => {
          $addUpdateTag(CONVERSION_TAG);
          if (!$convertTypedSpace()) typed = $convertTypedMarkup();
        },
        { discrete: true },
      );
    },
  );

  return {
    dispose,
    $revert() {
      if (!typed || !$revertTypedMarkup(typed)) return false;
      typed = null;
      $addUpdateTag(CONVERSION_TAG);
      return true;
    },
  };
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
