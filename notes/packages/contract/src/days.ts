/**
 * 日付のノート。タイトルが日付の、ふつうのノートで、`[[2027年1月5日]]` と書けば指せる。
 * 日付は「2027-01-05」の形で持ち回る。時刻を持たないので、どこで読んでも、同じ日になる。
 */

/** 日付のノートのタイトルの形。同じ書き方のまま、データベースでも使う。 */
export const DAY_TITLE = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/u;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = '日月火水木金土';

/** 端末の時計で見た、その時刻の日付。 */
export const dayOf = (time: Date): string =>
  toDay(Date.UTC(time.getFullYear(), time.getMonth(), time.getDate()));

/** 例：2027年1月5日 */
export function dayTitle(day: string): string {
  const [year, month, date] = partsOf(day);
  return `${year}年${month}月${date}日`;
}

/** 日付のノートのタイトルなら、その日付。「2027年01月05日」は違う名前のノートなので、日付とみなさない。 */
export function readDayTitle(title: string): string | null {
  // 同じノートとして開ける書き方（noteKey）なら、どれでも読む。
  const text = title.normalize('NFKC').trim();
  const [, year, month = '', date = ''] = text.match(DAY_TITLE) ?? [];
  if (!year) return null;
  const day = `${year}-${month.padStart(2, '0')}-${date.padStart(2, '0')}`;
  return isDay(day) && dayTitle(day) === text ? day : null;
}

/** 暦にある日付か。「2027-02-30」は違う。 */
export const isDay = (text: string): boolean => {
  const [year = 0, month = 0, date = 0] = partsOf(text);
  return year > 0 && toDay(Date.UTC(year, month - 1, date)) === text;
};

export const addDays = (day: string, count: number): string => toDay(timeOf(day) + count * DAY_MS);

/** 例：1月5日（火） */
export function dayLabel(day: string): string {
  const [, month, date] = partsOf(day);
  return `${month}月${date}日（${WEEKDAYS[new Date(timeOf(day)).getUTCDay()]}）`;
}

export interface NamedDay {
  name: string;
  /** 名前のほかに、この言葉でも見つかる。 */
  words: readonly string[];
  day: string;
}

/** 名前で選べる日。来週の月曜は、今日より後の、最初の月曜。 */
export function namedDays(today: string): NamedDay[] {
  const weekday = new Date(timeOf(today)).getUTCDay();
  return [
    { name: '今日', words: ['きょう', 'kyou', 'today'], day: today },
    { name: '明日', words: ['あした', 'あす', 'ashita', 'tomorrow'], day: addDays(today, 1) },
    {
      name: '来週の月曜',
      words: ['らいしゅう', 'raishuu'],
      day: addDays(today, weekday === 0 ? 1 : 8 - weekday),
    },
  ];
}

const partsOf = (day: string) => (day.match(DAY) ?? []).slice(1).map(Number);
const toDay = (time: number) => new Date(time).toISOString().slice(0, 10);
const timeOf = (day: string) => Date.parse(`${day}T00:00:00Z`);
