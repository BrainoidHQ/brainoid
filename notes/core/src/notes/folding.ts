import type { SnippetPart } from '@brainoid/notes-contract';

/** 検索のための文字の扱い。探す側と探される側が、必ず同じ関数を通ること。 */

const TERMS_MAX = 10;
const TERM_LENGTH_MAX = 100;
const SNIPPET_BEFORE = 24;
const SNIPPET_LENGTH = 120;

/** 濁点や結合文字は、前の文字と一緒に扱う。分けて直すと「ｶﾞ」が「カ゛」になる。 */
const CHARACTERS = /\P{M}[\p{M}\uFF9E\uFF9F]*/gsu;

function foldCharacter(character: string): string {
  if (character === '\n') return character;
  return character.normalize('NFKC').toLowerCase().replace(/\s/gu, ' ');
}

/** 全角と半角、大文字と小文字の違いをなくす。改行だけは残す。 */
export const foldText = (text: string): string =>
  (text.match(CHARACTERS) ?? []).map(foldCharacter).join('');

/** 空白で区切った言葉。すべてを含むノートを探す。 */
export function searchTerms(query: string): string[] {
  const terms = foldText(query).split(/\s+/u).filter(Boolean);
  return [...new Set(terms)].slice(0, TERMS_MAX).map((term) => term.slice(0, TERM_LENGTH_MAX));
}

/** foldTextを通した文字に出てくる、1文字と2文字のすべて。 */
export function gramsOf(projectId: string, folded: string): number[] {
  const seed = hash(projectId, OFFSET);
  const grams = new Set<number>();
  let previous = '';
  for (const character of folded) {
    if (character === ' ' || character === '\n') {
      previous = '';
      continue;
    }
    grams.add(hash(character, seed) | 0);
    if (previous) grams.add(hash(previous + character, seed) | 0);
    previous = character;
  }
  return [...grams];
}

/** 言葉を探すときに使う数。2文字以上なら、1文字ずつの分は絞り込みに役立たないので省く。 */
export function gramsToFind(projectId: string, term: string): number[] {
  const characters = [...term];
  if (characters.length < 2) return gramsOf(projectId, term);
  const seed = hash(projectId, OFFSET);
  return characters.slice(1).map((character, n) => hash(`${characters[n]}${character}`, seed) | 0);
}

// FNV-1a。ほかの文字と同じ数になっても、foldedをもう一度確かめるので、間違った結果は出ない。
const OFFSET = 0x811c9dc5;
function hash(text: string, seed: number): number {
  let value = seed;
  for (let n = 0; n < text.length; n++) {
    value = Math.imul(value ^ text.charCodeAt(n), 0x01000193) >>> 0;
  }
  return value;
}

/** 最初に見つかった場所の前後を、見つかった言葉に印を付けて返す。 */
export function makeSnippet(body: string, terms: readonly string[]): SnippetPart[] {
  // 元の文字と、直した文字の位置を対応させる。直すと文字数が変わることがある。
  const characters: string[] = body.match(CHARACTERS) ?? [];
  const starts: number[] = [];
  let folded = '';
  for (const character of characters) {
    starts.push(folded.length);
    folded += foldCharacter(character);
  }
  const first = Math.min(
    ...terms.map((term) => folded.indexOf(term)).map((at) => (at === -1 ? Infinity : at)),
  );
  const firstIndex = first === Infinity ? 0 : lastAtOrBefore(starts, first);
  const from = Math.max(
    characters.lastIndexOf('\n', firstIndex) + 1,
    firstIndex - SNIPPET_BEFORE,
    0,
  );
  const to = Math.min(characters.length, from + SNIPPET_LENGTH);

  const hits = new Set<number>();
  for (const term of terms) {
    for (let at = folded.indexOf(term); at !== -1; at = folded.indexOf(term, at + 1)) {
      const begin = lastAtOrBefore(starts, at);
      if (begin >= to) break;
      const end = lastAtOrBefore(starts, at + term.length - 1);
      for (let index = begin; index <= end; index++) hits.add(index);
    }
  }
  const parts: SnippetPart[] = [];
  for (let index = from; index < to; index++) {
    const hit = hits.has(index);
    const text = characters[index] === '\n' ? ' ' : (characters[index] ?? '');
    const last = parts.at(-1);
    if (last?.hit === hit) last.text += text;
    else parts.push({ text, hit });
  }
  return parts;
}

/** 並んだ数の中で、value以下の最後の場所。 */
function lastAtOrBefore(sorted: readonly number[], value: number): number {
  let low = 0;
  let high = sorted.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((sorted[middle] ?? 0) <= value) low = middle;
    else high = middle - 1;
  }
  return low;
}
