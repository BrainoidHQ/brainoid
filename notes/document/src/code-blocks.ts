import { $isCodeLineNode, $isTaskLineNode, type CodeLineNode, type TaskLineNode } from './nodes.ts';
import { $lines, $selectedLines } from './positions.ts';

/** 続いたコードの行を、1つのコードブロックとして扱う。 */

/** 言語と字下げが同じ行が続くところが、1つのブロック。Markdownで書き出すときの囲みと同じ。 */
export function $codeBlocks(): CodeLineNode[][] {
  const blocks: CodeLineNode[][] = [];
  let open: CodeLineNode[] | null = null;
  for (const line of $lines()) {
    if (!$isCodeLineNode(line)) {
      open = null;
      continue;
    }
    const [first] = open ?? [];
    const isNext =
      first?.getLanguage() === line.getLanguage() && first.getIndent() === line.getIndent();
    if (open && isNext) open.push(line);
    else {
      open = [line];
      blocks.push(open);
    }
  }
  return blocks;
}

/** この鍵の行を含むブロック。 */
export const $codeBlockOf = (key: string): CodeLineNode[] | null =>
  $codeBlocks().find((block) => block.some((line) => line.getKey() === key)) ?? null;

export const $codeText = (block: readonly CodeLineNode[]): string =>
  block.map((line) => line.getTextContent()).join('\n');

/** 選んだチェックリストの行に、印を付ける。すべてに付いていれば外す。チェックリストの行がなければfalse。 */
export function $toggleDone(lines: readonly TaskLineNode[] = $selectedTasks()): boolean {
  const isDone = !lines.every((line) => line.isDone());
  for (const line of lines) line.setDone(isDone);
  return lines.length > 0;
}

const $selectedTasks = () => $selectedLines().filter($isTaskLineNode);
