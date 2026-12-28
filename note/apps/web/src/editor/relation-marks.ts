import { $isCodeLineNode, $relationRange } from '@brainoid/document';
import {
  $getNodeByKey,
  $isElementNode,
  getDOMTextNode,
  type LexicalEditor,
  type NodeKey,
} from 'lexical';

const NAME = 'relation';

/**
 * 「著者::」を薄い色で見せる。ブラウザの塗り分けの機能を使うので、本文にもHTMLにも
 * 何も足さない。この機能がない古いブラウザでは、ふつうの色で見える。
 */
export function registerRelationMarks(editor: LexicalEditor): () => void {
  if (typeof CSS === 'undefined' || !('highlights' in CSS)) return () => {};
  const marks = CSS.highlights.get(NAME) ?? new Highlight();
  CSS.highlights.set(NAME, marks);
  const ranges = new Map<NodeKey, Range>();
  const forget = (key: NodeKey) => {
    const range = ranges.get(key);
    if (range) marks.delete(range);
    ranges.delete(key);
  };

  const pointOf = ({ key, offset }: { key: NodeKey; offset: number }) => {
    const element = editor.getElementByKey(key);
    const text = element && getDOMTextNode(element);
    return text ? ([text, Math.min(offset, text.length)] as const) : null;
  };
  const stop = editor.registerUpdateListener(({ dirtyElements, editorState }) => {
    editorState.read(() => {
      for (const key of dirtyElements.keys()) {
        const line = $getNodeByKey(key);
        forget(key);
        if (!$isElementNode(line) || line.getParent()?.getKey() !== 'root') continue;
        const found = $isCodeLineNode(line) ? null : $relationRange(line);
        const start = found && pointOf(found.start);
        const end = found && pointOf(found.end);
        if (!start || !end) continue;
        const range = new Range();
        range.setStart(...start);
        range.setEnd(...end);
        marks.add(range);
        ranges.set(key, range);
      }
    });
  });
  return () => {
    stop();
    for (const key of [...ranges.keys()]) forget(key);
  };
}
