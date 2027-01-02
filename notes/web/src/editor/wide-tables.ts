import { type LexicalEditor, mergeRegister } from 'lexical';

/** 幅に収まらない表があるかを、本文に印として付ける。横に動かしても、表のほかの行は動かないようにする。 */
export function registerWideTables(editor: LexicalEditor, root: HTMLElement): () => void {
  const refresh = () => {
    const isWide = root.scrollWidth > root.clientWidth && root.querySelector('.table-row') !== null;
    root.toggleAttribute('data-wide', isWide);
  };
  const resize = new ResizeObserver(refresh);
  resize.observe(root);
  return mergeRegister(
    editor.registerUpdateListener(({ dirtyElements }) => {
      if (dirtyElements.size > 0) requestAnimationFrame(refresh);
    }),
    () => resize.disconnect(),
  );
}
