import { isDay, noteKey } from '@brainoid/notes-contract';
import { linkedTitles } from '@brainoid/notes-document';

/**
 * 欄に書かれた値を、条件と比べる。「評価が4以上」「2026年に読んだ」のように、外部のAIが頼んでくる。
 *
 * 欄には、数も日付も、人が書いたままの文字で入っている。「4」「★★★★」「4.5点」「2026年3月1日」「2026-03」の、
 * どれでも比べられるように読む。読めない値は、条件に合わないものとして扱う。
 */

export const OPERATORS = [
  'eq',
  'ne',
  'contains',
  'gt',
  'gte',
  'lt',
  'lte',
  'exists',
  'missing',
] as const;
export type Operator = (typeof OPERATORS)[number];

export interface Condition {
  property: string;
  op: Operator;
  value?: string | undefined;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** 数か、日付の幅。「2026年」は、1月1日から12月31日まで。 */
export interface Amount {
  kind: 'number' | 'day';
  from: number;
  to: number;
}

/** 「[[宮沢賢治]]」も「宮沢賢治」も、同じ値とみなす。 */
const plain = (value: string) => value.replace(/\[\[([^[\]]*)\]\]/gu, '$1').trim();

const numberOf = (value: number): Amount => ({ kind: 'number', from: value, to: value });

const DAY = /^(\d{4})(?:年|[-/.])\s?(\d{1,2})(?:月|[-/.])\s?(\d{1,2})日?(?!\d)/u;
const MONTH = /^(\d{4})(?:年|[-/])\s?(\d{1,2})月?(?!\d)/u;
const YEAR = /^(\d{4})年/u;

const pad = (value = '') => value.padStart(2, '0');
const startOf = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** 年と月から、その間の日付の幅を作る。月がなければ、1年。 */
function spanOf(year: number, month?: number): Amount {
  const from = Date.UTC(year, (month ?? 1) - 1, 1);
  const next = month === undefined ? Date.UTC(year + 1, 0, 1) : Date.UTC(year, month, 1);
  return { kind: 'day', from, to: next - DAY_MS };
}

/** 数にも日付にも読めなければ、null。 */
export function readAmount(value: string): Amount | null {
  const text = plain(value).normalize('NFKC');
  const [, year, month, date] = text.match(DAY) ?? [];
  if (year) {
    const day = `${year}-${pad(month)}-${pad(date)}`;
    return isDay(day) ? { kind: 'day', from: startOf(day), to: startOf(day) } : null;
  }
  const [, yearOfMonth, onlyMonth] = text.match(MONTH) ?? [];
  if (yearOfMonth && Number(onlyMonth) >= 1 && Number(onlyMonth) <= 12) {
    return spanOf(Number(yearOfMonth), Number(onlyMonth));
  }
  const [, onlyYear] = text.match(YEAR) ?? [];
  if (onlyYear) return spanOf(Number(onlyYear));
  if (/^(?:[★☆⭐]\uFE0F?)+$/u.test(text)) return numberOf([...text.matchAll(/[★⭐]/gu)].length);
  const [found] = text.match(/-?\d[\d,]*(?:\.\d+)?/) ?? [];
  return found ? numberOf(Number(found.replaceAll(',', ''))) : null;
}

const isYear = ({ kind, from }: Amount) =>
  kind === 'number' && Number.isInteger(from) && from >= 1_000 && from <= 9_999;

/** 「2026」は、日付と比べるときだけ、年として読む。 */
function alike(a: Amount, b: Amount): [Amount, Amount] | null {
  if (a.kind === b.kind) return [a, b];
  if (isYear(a)) return [spanOf(a.from), b];
  if (isYear(b)) return [a, spanOf(b.from)];
  return null;
}

const COMPARISONS = {
  eq: (a: Amount, b: Amount) => a.from >= b.from && a.to <= b.to,
  gt: (a: Amount, b: Amount) => a.from > b.to,
  gte: (a: Amount, b: Amount) => a.from >= b.from,
  lt: (a: Amount, b: Amount) => a.to < b.from,
  lte: (a: Amount, b: Amount) => a.to <= b.to,
};
export const isComparison = (op: Operator): op is keyof typeof COMPARISONS => op in COMPARISONS;

function compares(op: keyof typeof COMPARISONS, value: string, asked: Amount | null): boolean {
  const amount = asked && readAmount(value);
  const pair = amount && alike(amount, asked);
  return pair ? COMPARISONS[op](...pair) : false;
}

const isSame = (value: string, asked: string) =>
  [plain(value), ...linkedTitles(value)].map(noteKey).includes(noteKey(plain(asked)));

/** 条件に合うか。同じ欄に値がいくつかあれば、どれか1つでも合えばよい。 */
export function matches(values: readonly string[], { op, value = '' }: Condition): boolean {
  const written = values.filter((one) => one.trim());
  const asked = readAmount(value);
  const isEqual = (one: string) => isSame(one, value) || compares('eq', one, asked);
  switch (op) {
    case 'exists':
      return written.length > 0;
    case 'missing':
      return written.length === 0;
    case 'contains':
      return written.some((one) => noteKey(plain(one)).includes(noteKey(plain(value))));
    case 'eq':
      return written.some(isEqual);
    case 'ne':
      return !written.some(isEqual);
    default:
      return written.some((one) => compares(op, one, asked));
  }
}

/** 欄の値で並べる順。数と日付は大きさで、ほかは文字で比べる。値のないものは、いつも最後。 */
export function compareValues(
  a: readonly string[],
  b: readonly string[],
  isDescending: boolean,
): number {
  const [first, second] = [a.find((one) => one.trim()), b.find((one) => one.trim())];
  if (first === undefined || second === undefined) {
    return Number(first === undefined) - Number(second === undefined);
  }
  const [x, y] = [readAmount(first), readAmount(second)];
  const pair = x && y && alike(x, y);
  const order = pair
    ? pair[0].from - pair[1].from || pair[0].to - pair[1].to
    : plain(first).localeCompare(plain(second), 'ja');
  return isDescending ? -order : order;
}
