import { noteKey, type PropertyDefinition } from '@brainoid/notes-contract';
import { linkedTitles } from '@brainoid/notes-document';

/**
 * AIが決めた値が、本当にノートに書かれていることかを確かめる。AIへの頼み方ではなく、ここで守る。
 * よりどころの文が本文になければ、入れない。値がその文からわからなければ、もっともらしくても入れない。
 */

/** 比べるための形。全角と半角、リンクの印、書式の記号、空白の違いは無視する。 */
export const plain = (text: string): string =>
  noteKey(text.replace(/\[\[([^[\]\n]+)\]\]/g, '$1').replace(/[*`~]/g, '')).replace(/\s/g, '');

const QUOTE_MIN = 2;

/** よりどころの文が、変えずに写されているか。 */
export function isQuoted(text: string, quote: string): boolean {
  const key = plain(quote);
  return key.length >= QUOTE_MIN && plain(text).includes(key);
}

export type ValueKind = 'note' | 'date' | 'number' | 'image' | 'text';

/** 欄に何を書くか。クラスで決めていなければ、文字として扱う。 */
export function kindOf({ value, target }: Pick<PropertyDefinition, 'value' | 'target'>): ValueKind {
  if (target !== null) return 'note';
  if (value.includes('画像')) return 'image';
  if (value.includes('日付')) return 'date';
  return /(?<!複)数/.test(value) ? 'number' : 'text';
}

interface Grounds {
  quote: string;
  /** このノートに出てくる、いまあるノートの名前。 */
  names: readonly string[];
  /** ノートを書いた日。2027-01-05の形。 */
  writtenOn: string;
  /** 別の日に書き足したなら、最後に書いた日。「きのう」がどちらの日のことかわからないので、入れない。 */
  editedOn?: string;
}

/** よりどころの文からわかる値なら、欄に入れる形にそろえて返す。わからなければnull。 */
export function groundedValue(kind: ValueKind, value: string, grounds: Grounds): string | null {
  const { quote } = grounds;
  switch (kind) {
    case 'image':
      return null;
    case 'date': {
      const [date, edited] = [grounds.writtenOn, grounds.editedOn ?? grounds.writtenOn].map((day) =>
        dateIn(quote, value.trim(), day),
      );
      return date !== undefined && date === edited ? date : null;
    }
    case 'number':
      return numberIn(quote, value);
    case 'note':
      return linkIn(value, grounds);
    default:
      // 欄の決まりがなくても、ノートの名前なら、リンクとして確かめる。
      if (linkedTitles(value).length) return linkIn(value, grounds);
      return plain(value) && plain(quote).includes(plain(value)) ? value.trim() : null;
  }
}

// ---- ノートの名前 ----

/** 「田中さん」から「田中太郎」を選ぶときに、同じでないといけない、はじめの文字の数。 */
const FRAGMENT_MIN = 2;

/**
 * 文に名前がそのまま出てくるか、いまあるノートのうちの1つだけに当てはまるとき。
 * 「田中さん」に当てはまる人が2人いれば、どちらも選ばない。
 */
function linkIn(value: string, { quote, names }: Grounds): string | null {
  const title = linkedTitles(value)[0] ?? value.trim();
  const key = plain(title);
  if (!key || /[[\]\n]/.test(title)) return null;
  const text = plain(quote);
  const known = names.find((name) => plain(name) === key);
  if (text.includes(key)) {
    if (known) return `[[${known}]]`;
    // 「田中」という新しい名前にせず、もういる「田中太郎」のことかもしれないと考える。
    const isPartOfKnown = names.some((name) => plain(name).startsWith(key));
    return isPartOfKnown ? null : `[[${title}]]`;
  }
  if (!known) return null;
  for (let length = key.length - 1; length >= FRAGMENT_MIN; length--) {
    const fragment = key.slice(0, length);
    if (!text.includes(fragment)) continue;
    const matching = names.filter((name) => plain(name).startsWith(fragment));
    return matching.length === 1 ? `[[${known}]]` : null;
  }
  return null;
}

// ---- 数 ----

const NUMBER = /-?\d+(?:\.\d+)?/g;

function numberIn(quote: string, value: string): string | null {
  const number = value
    .normalize('NFKC')
    .replace(/(?<=\d),(?=\d{3})/g, '')
    .trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(number)) return null;
  const text = quote.normalize('NFKC').replace(/(?<=\d),(?=\d{3})/g, '');
  const written = [...text.matchAll(NUMBER)].map(([found]) => Number(found));
  const stars = text.match(/[★⭐]/gu)?.length ?? 0;
  if (stars) written.push(stars);
  return written.includes(Number(number)) ? number : null;
}

// ---- 日付 ----

const DAY_MS = 86_400_000;
/** 「きのう」のような言葉と、書いた日からの日数。長い言葉から先に見る。 */
const RELATIVE: readonly [RegExp, number][] = [
  [/一昨日|おととい/, -2],
  [/昨日|昨夜|昨晩|きのう|ゆうべ/, -1],
  [/明後日|あさって/, 2],
  [/明日|あした/, 1],
  [/今日|本日|今朝|今夜|今晩|きょう/, 0],
];
const FULL_DATE = /(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/g;
const MONTH_DAY = /(?<![\d/.-])(\d{1,2})\s*[-/月]\s*(\d{1,2})(?![\d/-])/g;
const DAY_ONLY = /(?<![\d月/.-])(\d{1,2})\s*日(?!間|後|前|目|以|ほど|くらい|ぐらい)/g;

const toDay = (time: number) => new Date(time).toISOString().slice(0, 10);

/** その月にない日（2月30日など）なら、null。 */
function timeOf(year: number, month: number, day: number): number | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.getTime() : null;
}

/** 文にある日付のうち、値と同じもの。AIが年だけを間違えたなら、文からわかる年に直す。 */
function dateIn(quote: string, value: string, writtenOn: string): string | undefined {
  const dates = datesIn(quote, writtenOn);
  return dates.includes(value) ? value : dates.find((date) => date.slice(5) === value.slice(5));
}

/** 文に書かれている日付。年や月が省かれていれば、書いた日にいちばん近いものにする。 */
export function datesIn(quote: string, writtenOn: string): string[] {
  const written = Date.parse(`${writtenOn}T00:00:00Z`);
  const { 0: year = 0, 1: month = 0 } = writtenOn.split('-').map(Number);
  const nearest = (times: (number | null)[]) =>
    times
      .filter((time) => time !== null)
      .toSorted((a, b) => Math.abs(a - written) - Math.abs(b - written))
      .slice(0, 1);
  let text = quote.normalize('NFKC');
  const found: number[] = [];
  const take = (pattern: RegExp, read: (match: RegExpExecArray) => number[]) => {
    for (const match of text.matchAll(pattern)) found.push(...read(match));
    // 読んだところを、ほかの読み方でもう一度読まない。
    text = text.replace(pattern, '　');
  };
  take(FULL_DATE, ([, y, m, d]) => {
    const time = timeOf(Number(y), Number(m), Number(d));
    return time === null ? [] : [time];
  });
  take(MONTH_DAY, ([, m, d]) =>
    nearest([year - 1, year, year + 1].map((y) => timeOf(y, Number(m), Number(d)))),
  );
  take(DAY_ONLY, ([, d]) =>
    nearest(
      [month - 1, month, month + 1].map((m) => timeOf(year + yearsIn(m), monthIn(m), Number(d))),
    ),
  );
  for (const [pattern, days] of RELATIVE) {
    if (!pattern.test(text)) continue;
    found.push(written + days * DAY_MS);
    text = text.replace(new RegExp(pattern, 'g'), '　');
  }
  return [...new Set(found.map(toDay))];
}

const yearsIn = (month: number) => Math.floor((month - 1) / 12);
const monthIn = (month: number) => ((month + 11) % 12) + 1;
