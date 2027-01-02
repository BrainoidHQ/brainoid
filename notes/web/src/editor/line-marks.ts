import { $codeBlocks, $isNumberLineNode, $lines, countNumbers } from '@brainoid/notes-document';
import type { LexicalEditor } from 'lexical';
import { languageLabel } from '../parts/code-tokens.ts';

/**
 * 前後の行を見ないと決まらない見た目を、画面の行にだけ書く。本文には何も足さない。
 * 番号付きリストの番号と、コードブロックの始まりと終わり。
 */
export function registerLineMarks(editor: LexicalEditor): () => void {
  const mark = (key: string, name: string, value: string | null) => {
    const element = editor.getElementByKey(key);
    if (!element || (element.dataset[name] ?? null) === value) return;
    if (value === null) delete element.dataset[name];
    else element.dataset[name] = value;
  };
  return editor.registerUpdateListener(({ dirtyElements, editorState }) => {
    // 行の中で文字が変わっただけなら、行の並びは変わっていない。
    if (![...dirtyElements.values()].some(Boolean)) return;
    editorState.read(() => {
      const lines = $lines();
      const numbers = countNumbers(
        lines.map((line) => ({
          indent: line.getIndent(),
          start: $isNumberLineNode(line) ? line.getStart() : null,
        })),
      );
      for (const [index, line] of lines.entries()) {
        const number = numbers[index];
        if (number != null) mark(line.getKey(), 'number', String(number));
      }
      for (const block of $codeBlocks()) {
        for (const [index, line] of block.entries()) {
          mark(line.getKey(), 'first', index === 0 ? languageLabel(line.getLanguage()) : null);
          mark(line.getKey(), 'last', index === block.length - 1 ? '' : null);
        }
      }
    });
  });
}
