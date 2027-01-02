import { $isTaskLineNode, $toggleDone } from '@brainoid/notes-document';
import type { YCollabBinding } from '@lexical/y';
import { $getNearestNodeFromDOMNode, type LexicalEditor } from 'lexical';

/** チェックリストの四角を押したら、印を付け外しする。四角は、行の左の余白に描いてある。 */
export function registerTasks(
  editor: LexicalEditor,
  root: HTMLElement,
  collab: YCollabBinding,
): () => void {
  const lineAt = (event: MouseEvent): HTMLElement | null => {
    const line = event.target instanceof Element ? event.target.closest('.task-line') : null;
    if (!(line instanceof HTMLElement) || event.button !== 0 || !editor.isEditable()) return null;
    const padding = Number.parseFloat(getComputedStyle(line).paddingInlineStart) || 0;
    const distance = line.getBoundingClientRect().left + padding - event.clientX;
    return distance > 0 && distance < BOX_WIDTH ? line : null;
  };
  // 押したときに、カーソルが行へ移らないようにする。
  const onDown = (event: MouseEvent) => {
    if (lineAt(event)) event.preventDefault();
  };
  const onClick = (event: MouseEvent) => {
    const element = lineAt(event);
    if (!element) return;
    event.preventDefault();
    collab.binding.undoManager?.stopCapturing();
    editor.update(() => {
      const line = $getNearestNodeFromDOMNode(element);
      if ($isTaskLineNode(line)) $toggleDone([line]);
    });
  };
  root.addEventListener('mousedown', onDown);
  root.addEventListener('click', onClick);
  return () => {
    root.removeEventListener('mousedown', onDown);
    root.removeEventListener('click', onClick);
  };
}

/** 行の文字から左へ、ここまでを四角とみなす。1段分の字下げと同じ。 */
const BOX_WIDTH = 24;
