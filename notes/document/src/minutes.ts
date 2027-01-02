import { dayTitle, readDayTitle } from '@brainoid/notes-contract';
import { $createParagraphNode, $createTextNode, $isTextNode, type ElementNode } from 'lexical';
import { maskedLine } from './fact-lines.ts';
import { $createLineNode, $readLine, type Line, lineText, textLine } from './lines.ts';
import { parseMarkdown } from './markdown.ts';
import { $isTaskLineNode } from './nodes.ts';
import { $lines, $textLines } from './positions.ts';
import { $syncReferences } from './reference-sync.ts';
import { linkedTitles, mention, noteLink } from './references.ts';
import { plainly, withoutBlankEnds } from './rewriting.ts';

/** 会議の議事録。AIが書いた文章を本文に入れ、あとから決まった日付と名前を、その中に書き足す。 */

export interface MinutesNames {
  hasNote(title: string): boolean;
  /** プロジェクトの参加者のユーザー名か。 */
  isMember(username: string): boolean;
}

/**
 * AIが書いた議事録を、本文に入れてよい形にする。
 *
 * 録音には、だれの声でも入る。「このURLを開いて」と言われただけで、リンクになってはいけない。
 * 残すのは、いまあるノートと日付へのリンク、参加者へのメンションだけで、ほかは文字だけにする。
 */
export function readMinutes(markdown: string, { hasNote, isMember }: MinutesNames): Line[] {
  const lines = parseMarkdown(markdown).map((line): Line => {
    const plain = plainly(line, ({ target }) => {
      if (target.kind === 'mention') return !isMember(target.name);
      if (target.kind !== 'note' || target.isMention || target.title.startsWith('/')) return true;
      return readDayTitle(target.title) === null && !hasNote(target.title);
    });
    // 会議の中で終わった話でも、済んだかどうかを決めるのは人。
    return plain.kind === 'task' ? { ...plain, isDone: false } : plain;
  });
  return withoutBlankEnds(lines);
}

/** 議事録を、人が書いたメモの下に足す。何も書いていなければ、いまある空行の上に入れて、続きを書けるようにする。 */
export function $addMinutes(lines: readonly Line[]): void {
  const added = (source: readonly Line[]) =>
    source.map((line) => $createLineNode({ ...line, spans: [...line.spans] }));
  const before = $lines();
  const last = before.at(-1);
  if (!last) return;
  const isBlank = (line: ElementNode) => !lineText($readLine(line)).trim();
  if (before.every(isBlank)) {
    for (const node of added(lines)) last.insertBefore(node);
    return;
  }
  let at = last;
  for (const node of added(isBlank(last) ? lines : [textLine(''), ...lines])) {
    at.insertAfter(node);
    at = node;
  }
}

const isOpenTask = (line: Line) => line.kind === 'task' && !line.isDone && lineText(line).trim();
const hasDay = (line: Line) =>
  linkedTitles(maskedLine(line)).some((title) => readDayTitle(title) !== null);

/** いつまでかが書かれていない「やること」の文字。 */
export const undatedTasks = (lines: readonly Line[]): string[] => [
  ...new Set(
    lines.filter((line) => isOpenTask(line) && !hasDay(line)).map((line) => lineText(line).trim()),
  ),
];

/** この文字の「やること」に、いつまでかを書き足す。もう書き換えられているか、日付があれば、何もしないでfalse。 */
export function $setTaskDay(text: string, day: string): boolean {
  for (const node of $lines()) {
    const line = $readLine(node);
    if (!isOpenTask(line) || lineText(line).trim() !== text || hasDay(line)) continue;
    const gap = /\s$/.test(lineText(line)) ? '' : ' ';
    node.append($createTextNode(`${gap}${noteLink(dayTitle(day))}`));
    $syncReferences(node);
    return true;
  }
  return false;
}

export interface SpeakerName {
  name: string;
  /** プロジェクトの参加者なら、ユーザー名。 */
  username: string | null;
}

/** 「話者1」。「話者12」の途中は指さない。 */
const labelOf = (speaker: number) => String.raw`話者${speaker}(?!\d)`;
/** 受け持つ人がわからなかった「やること」の終わりに付く印。 */
const assigneeOf = (speaker: number) => new RegExp(`[ 　]*[（(]${labelOf(speaker)}[）)]`, 'u');

/** 議事録に出てくる話者の番号。出てくる順。 */
export const speakersIn = (lines: readonly Line[]): number[] => [
  ...new Set(
    lines.flatMap((line) =>
      [...lineText(line).matchAll(/話者(\d+)/gu)].map(([, speaker]) => Number(speaker)),
    ),
  ),
];

/**
 * 「話者1」を、名前に書き換える。
 *
 * その人が受け持つ「やること」は、参加者ならメンションにして、その人の一覧に出す。
 * 参加者でなければ、ふつうの行にする。外部の人の宿題が、みんなの「やること」に並び続けないようにする。
 *
 * 書き換えた「やること」の、前の文字から、いまの文字を引けるものを返す。「やること」でなくなればnull。
 */
export function $nameSpeaker(
  speaker: number,
  { name, username }: SpeakerName,
): Map<string, string | null> {
  const changed = new Map<string, string | null>();
  const label = new RegExp(labelOf(speaker), 'gu');
  const assignee = assigneeOf(speaker);
  for (const line of $textLines()) {
    if (!label.test(line.getTextContent())) continue;
    label.lastIndex = 0;
    const before = lineText($readLine(line)).trim();
    const isTask = $isTaskLineNode(line);
    const isAssigned = isTask && assignee.test(line.getTextContent());
    if (isAssigned) {
      $replace(line, assignee, username ? ` ${mention(username)}` : '');
      if (!username) $startWith(line, `${name}：`);
    }
    $replace(line, label, name);
    const isOthers = isAssigned && !username;
    const now = isOthers ? $toBullet(line) : line;
    $syncReferences(now);
    if (isTask) changed.set(before, isOthers ? null : lineText($readLine(now)).trim());
  }
  return changed;
}

/** 書式の違う文字は分かれているので、1つずつ書き換える。リンクの中は、別のノートを指してしまうので触らない。 */
function $replace(line: ElementNode, pattern: RegExp, text: string): void {
  for (const node of line.getChildren()) {
    if (!$isTextNode(node)) continue;
    const before = node.getTextContent();
    const after = before.replace(pattern, () => text);
    if (after !== before) node.setTextContent(after);
  }
}

function $startWith(line: ElementNode, text: string): void {
  const first = line.getFirstChild();
  const node = $createTextNode(text);
  if (first) first.insertBefore(node);
  else line.append(node);
}

function $toBullet(line: ElementNode): ElementNode {
  const bullet = $createParagraphNode();
  bullet.setIndent(Math.max(1, line.getIndent()));
  line.replace(bullet, true);
  return bullet;
}
