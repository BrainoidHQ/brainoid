import {
  $caret,
  $completeMention,
  $convertTypedSpace,
  $mentionJustTyped,
  noteMention,
} from '@brainoid/notes-document';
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
 * 自分が打った空白をきっかけに、打った直後の文字を変える。行頭の記号は、字下げや見出しにする。
 * 「@」に続けて打ったエージェントの名前は、候補から選んだときと同じメンションにする。
 * 文字の書式は、打った記号からは変えない。選んで付ける（format-bar.tsx）。
 */
export function registerConversions(
  editor: LexicalEditor,
  collab: YCollabBinding,
  isAgent: (name: string) => boolean,
): () => void {
  return editor.registerUpdateListener(({ tags, dirtyLeaves, editorState, prevEditorState }) => {
    if (tags.has(CONVERSION_TAG)) return;
    if (dirtyLeaves.size === 0 || editor.isComposing()) return;
    const isOwnTyping = ![COLLABORATION_TAG, HISTORIC_TAG, PASTE_TAG].some((tag) => tags.has(tag));
    if (!isOwnTyping) return;
    const before = $typedBefore(editorState, prevEditorState);
    if (!before || !/[ \u3000]$/.test(before)) return;
    const name = editorState.read($mentionJustTyped);
    const agent = name !== null && isAgent(name) ? name : null;
    // 「[ ] 」だけは、記号の中に空白がある。
    if (agent === null && !/^(?:\S*|[[［][ \u3000][\]］]).$/.test(before)) return;
    // 元に戻すと、まず変換だけが戻り、打った文字が見える。
    collab.binding.undoManager?.stopCapturing();
    editor.update(
      () => {
        $addUpdateTag(CONVERSION_TAG);
        if (agent === null) $convertTypedSpace();
        else $completeMention(noteMention(agent));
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
