import {
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  $setCompositionKey,
  COLLABORATION_TAG,
  type LexicalEditor,
} from 'lexical';

/**
 * 日本語の変換中の文字を、相手が消したときの後始末。
 *
 * ブラウザは、変換していた文字がなくなると、知らせずに変換をやめる。Lexicalは変換が続いていると
 * 思い込み、次に確定した文字を、その次に打った文字で上書きし、相手がその行に書いた文字も隠し続ける。
 * だから、もう終わったと伝える。
 */
export function watchComposition(editor: LexicalEditor, root: HTMLElement): () => void {
  let composed = '';
  const finish = () => {
    if (editor.isComposing()) editor.update(() => $setCompositionKey(null), { discrete: true });
  };
  const onUpdate = (event: CompositionEvent) => {
    composed = event.data;
  };
  // 変換が続いているなら、新しい変換も、変換を通らない文字も、来るはずがない。
  const onInput = (event: InputEvent) => {
    if (event.inputType === 'insertText' && !event.isComposing) finish();
  };
  root.addEventListener('compositionstart', finish, true);
  root.addEventListener('compositionupdate', onUpdate, true);
  root.addEventListener('beforeinput', onInput, true);

  /** 変換している文字が、カーソルのところにまだあるか。続いている間は、相手の編集では変わらない。 */
  const $isAlive = () => {
    const selection = $getSelection();
    if (!$isRangeSelection(selection)) return false;
    const node = selection.anchor.getNode();
    const { offset } = selection.anchor;
    if (!$isTextNode(node)) return false;
    const near = [Math.max(0, offset - composed.length), offset + composed.length] as const;
    return node
      .getTextContent()
      .slice(...near)
      .includes(composed);
  };
  const stop = editor.registerUpdateListener(({ tags, editorState }) => {
    if (!tags.has(COLLABORATION_TAG) || !editor.isComposing()) return;
    if (!editorState.read($isAlive)) queueMicrotask(finish);
  });
  return () => {
    root.removeEventListener('compositionstart', finish, true);
    root.removeEventListener('compositionupdate', onUpdate, true);
    root.removeEventListener('beforeinput', onInput, true);
    stop();
  };
}
