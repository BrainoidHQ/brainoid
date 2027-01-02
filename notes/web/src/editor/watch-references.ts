import { $isReferenceNode, ReferenceNode } from '@brainoid/notes-document';
import {
  $getNodeByKey,
  type LexicalEditor,
  mergeRegister,
  type NodeKey,
  type NodeMutation,
} from 'lexical';

/**
 * 本文の参照が増えた、変わった、消えたことを知らせる。
 *
 * Lexicalの変更の知らせは、印そのものが変わったときにしか来ない。「@A」に「I」を足して「@AI」に
 * したときのように、中の文字だけが変わったぶんは、ここで補う。
 */
export function watchReferences(
  editor: LexicalEditor,
  listen: (key: NodeKey, change: NodeMutation, tags: ReadonlySet<string>) => void,
): () => void {
  return mergeRegister(
    editor.registerMutationListener(ReferenceNode, (changes, { updateTags }) => {
      for (const [key, change] of changes) listen(key, change, updateTags);
    }),
    editor.registerUpdateListener(({ editorState, dirtyElements, tags }) => {
      const touched = editorState.read(() =>
        [...dirtyElements].flatMap(([key, isChanged]) =>
          !isChanged && $isReferenceNode($getNodeByKey(key)) ? [key] : [],
        ),
      );
      for (const key of touched) listen(key, 'updated', tags);
    }),
  );
}
