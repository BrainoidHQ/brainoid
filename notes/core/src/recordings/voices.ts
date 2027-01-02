import type { Utterance } from '@brainoid/notes-contract';

/** 分けて文字にした録音を、1つの会話につなぎ直す。時刻は、どれも録音の始まりからの秒数。 */

export interface Word {
  from: number;
  to: number;
  speaker: string;
  text: string;
}

/** 長い録音の一部。次の一部とは、少し重ねて切ってある。 */
export interface Part {
  from: number;
  to: number;
  words: Word[];
}

/** 重なりの中で、これだけ一緒に話していれば、同じ人とみなす。 */
const SAME_SECONDS = 1;
/** これだけ黙ったら、同じ人でも、次の発言とみなす。 */
const SILENCE_SECONDS = 2;
/** 1つの発言の文字の数。これを超えたら、話が切れなくても分ける。元の会話で、時刻を追いやすくする。 */
const UTTERANCE_MAX = 200;

/**
 * 話者の名前は、一部ごとに付け直されるので、前の一部の「1人目」と、次の一部の「1人目」は、同じ人とは限らない。
 * 重なっているところで、同じ時刻に話していた人どうしを、同じ人とみなす。
 */
export function joinParts(parts: readonly Part[]): Word[] {
  let joined: Word[] = [];
  let count = 0;
  let before: Part | null = null;
  for (const part of parts) {
    const known = before ? matchSpeakers(joined, part, before.to) : new Map<string, string>();
    const names = new Map(known);
    const words = part.words.map((word) => {
      const name = names.get(word.speaker) ?? String(++count);
      names.set(word.speaker, name);
      return { ...word, speaker: name };
    });
    // 切れ目の近くの言葉は、途中で切れて聞き違えやすい。重なりの真ん中で、次の一部に移る。
    const seam = before ? (part.from + before.to) / 2 : Number.NEGATIVE_INFINITY;
    const middle = ({ from, to }: Word) => (from + to) / 2;
    joined = [
      ...joined.filter((word) => middle(word) < seam),
      ...words.filter((word) => middle(word) >= seam),
    ];
    before = part;
  }
  return joined;
}

/** 長く重なる組から順に、1人ずつ決める。 */
function matchSpeakers(before: readonly Word[], part: Part, end: number): Map<string, string> {
  const shared = new Map<string, number>();
  const earlier = before.filter(({ to }) => to > part.from);
  for (const word of part.words) {
    if (word.from >= end) continue;
    for (const other of earlier) {
      const seconds = Math.min(word.to, other.to) - Math.max(word.from, other.from);
      if (seconds <= 0) continue;
      const pair = JSON.stringify([word.speaker, other.speaker]);
      shared.set(pair, (shared.get(pair) ?? 0) + seconds);
    }
  }
  const matched = new Map<string, string>();
  const taken = new Set<string>();
  for (const [pair, seconds] of [...shared].toSorted(([, a], [, b]) => b - a)) {
    const [speaker, other] = JSON.parse(pair) as [string, string];
    if (seconds < SAME_SECONDS || matched.has(speaker) || taken.has(other)) continue;
    matched.set(speaker, other);
    taken.add(other);
  }
  return matched;
}

/** 続けて話したところをまとめる。話者は、話し始めた順に、1から数える。 */
export function toUtterances(words: readonly Word[]): Utterance[] {
  const speakers = new Map<string, number>();
  const utterances: Utterance[] = [];
  let end = 0;
  for (const { from, to, speaker: name, text } of words) {
    const word = text.trim();
    if (!word) continue;
    const speaker = speakers.get(name) ?? speakers.size + 1;
    speakers.set(name, speaker);
    const last = utterances.at(-1);
    const isNext =
      !last ||
      last.speaker !== speaker ||
      from - end > SILENCE_SECONDS ||
      last.text.length >= UTTERANCE_MAX;
    if (isNext) utterances.push({ at: Math.max(0, Math.floor(from)), speaker, text: word });
    else last.text += needsSpace(last.text, word) ? ` ${word}` : word;
    end = to;
  }
  return utterances;
}

/** 日本語は続けて書き、英語の言葉のあいだだけを空ける。 */
const needsSpace = (before: string, after: string) =>
  /[\p{Script=Latin}\p{N}.,!?'’)]$/u.test(before) && /^[\p{Script=Latin}\p{N}(]/u.test(after);
