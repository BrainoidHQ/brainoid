import { createHash } from 'node:crypto';
import { addDays, dayTitle, noteKey, readDayTitle, TASKS_TITLE } from '@brainoid/notes-contract';
import {
  $isTaskLineNode,
  $lines,
  $readLine,
  type Line,
  lineText,
  linkedTitles,
  maskedLine,
  scanReferences,
} from '@brainoid/notes-document';

/** 本文の中の、チェックリストの行。終わっていないものを写しておき、一覧で押されたら、元の行を探す。 */

/** 1つのノートから集める行の数。これより長いリストは、やることとして並べても読めない。 */
const TASKS_MAX = 1_000;
/** 一覧に出す文字の数。続きは、元のノートで読む。 */
const TEXT_MAX = 500;

export interface FoundTask {
  position: number;
  mark: string;
  text: string;
  day: string | null;
  mentions: string[];
}

/** 終わっていない行。何も書いていない四角は、書きかけなので集めない。 */
export function findTasks(lines: readonly Line[]): FoundTask[] {
  const tasks: FoundTask[] = [];
  const markOf = createMarker();
  for (const [position, line] of lines.entries()) {
    if (line.kind !== 'task') continue;
    const text = lineText(line).trim();
    const mark = markOf(text);
    if (line.isDone || !text) continue;
    const masked = maskedLine(line);
    const names = scanReferences(masked).flatMap(({ target }) =>
      target.kind === 'mention' ? [noteKey(target.name)] : [],
    );
    tasks.push({
      position,
      mark,
      text: shorten(text),
      // いくつか書いてあれば、早いほうから気に掛ける。ほかの日のノートには、リンクとして出る。
      day: linkedTitles(masked).map(readDayTitle).filter(isFound).sort()[0] ?? null,
      mentions: [...new Set(names)],
    });
    if (tasks.length === TASKS_MAX) break;
  }
  return tasks;
}

/** 印の指す行に、済んだ印を付けるか、外す。書き換えられたか、消えていればfalse。 */
export function $tickLine(mark: string, isDone: boolean): boolean {
  const markOf = createMarker();
  for (const node of $lines()) {
    if (!$isTaskLineNode(node) || markOf(lineText($readLine(node)).trim()) !== mark) continue;
    node.setDone(isDone);
    return true;
  }
  return false;
}

/**
 * 行を指す印。行の文字と、同じ文字の行の中で何番目か。
 * 一覧を見てから押すまでに、上に行が足されても、ほかの行が書き換えられても、同じ行を指す。
 * その行が書き換えられていれば、どの行も指さない。済んだ行も数えるので、押しても番号はずれない。
 */
function createMarker(): (text: string) => string {
  const counts = new Map<string, number>();
  return (text) => {
    const count = counts.get(text) ?? 0;
    counts.set(text, count + 1);
    return `${createHash('sha256').update(text).digest('base64url').slice(0, 22)}.${count}`;
  };
}

/** この行が並ぶところを開いている人に知らせるための、ノートの名前。 */
export function placesOf(tasks: readonly { day: string | null }[]): string[] {
  if (!tasks.length) return [];
  const days = new Set(tasks.flatMap(({ day }) => day ?? []));
  // 今日のノートには、過ぎたものも並ぶ。今日がいつかは見る人の端末で決まるので、前後の日にも知らせる。
  const now = new Date().toISOString().slice(0, 10);
  const near = [-1, 0, 1].map((count) => addDays(now, count));
  const open = near.filter((today) => [...days].some((day) => day <= today));
  return [TASKS_TITLE, ...[...days, ...open].map(dayTitle)].map(noteKey);
}

const isFound = (day: string | null): day is string => day !== null;
const shorten = (text: string) => {
  const letters = [...text];
  return letters.length > TEXT_MAX ? `${letters.slice(0, TEXT_MAX).join('')}…` : text;
};
