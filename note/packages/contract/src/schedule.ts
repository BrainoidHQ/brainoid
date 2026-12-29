/**
 * 「いつ:: 毎朝7時」の読み取りと、次に働く時刻。
 * 画面とサーバーが同じ読み方をするので、承認する人が見た予定のとおりに動く。
 */

export interface Schedule {
  days:
    | { every: 'day' }
    /** 0が日曜。 */
    | { every: 'week'; on: number[] }
    /** その日がない月は、月の最後の日に働く。 */
    | { every: 'month'; on: number[] };
  times: { hour: number; minute: number }[];
}

export const SCHEDULE_EXAMPLES =
  '「毎朝7時」「平日18時30分」「毎週月曜9時」「毎月1日8時」「[[本]]にページが追加されたら」';

const WEEKDAYS = '日月火水木金土';
const SEPARATOR = '(?:[・、,/]|と)';
const DAY = `[${WEEKDAYS}](?:曜日?)?`;
const DATE = String.raw`\d{1,2}日`;
const TIME = String.raw`(?:午前|午後|朝|昼|夕方|夜)?\d{1,2}(?:時(?:\d{1,2}分|半)?|:\d{2})`;
const PATTERN = new RegExp(
  `^(?:(?<daily>毎日|毎朝|毎晩|毎夕)|(?<group>平日|土日|週末)|毎週(?<week>${DAY}(?:${SEPARATOR}?${DAY})*)|毎月(?<month>${DATE}(?:${SEPARATOR}${DATE})*))` +
    `(?:の|は)?(?<times>${TIME}(?:${SEPARATOR}${TIME})*)?(?:に|ごろ|頃)*$`,
  'u',
);
/** 費用がかかるので、1日に何度も働かせない。 */
export const SCHEDULE_TIMES_MAX = 4;
/** 時刻を書かなかったとき。 */
const USUAL: Record<string, string> = { 毎朝: '7時', 毎夕: '18時', 毎晩: '21時' };

/** 読み取れなければnull。推測で動かさず、書き方を案内する。 */
export function parseSchedule(source: string): Schedule | null {
  const text = source
    .normalize('NFKC')
    .replace(/[\s。]+/gu, '')
    .replace(/〜|~/g, '');
  const match = text.match(PATTERN)?.groups;
  if (!match) return null;
  const { daily = '', group, week, month } = match;
  const written = match.times ?? USUAL[daily];
  if (!written) return null;

  const times = written.split(new RegExp(SEPARATOR, 'u')).map((time) => parseTime(time, daily));
  if (times.length > SCHEDULE_TIMES_MAX || times.some((time) => time === null)) return null;
  const days = parseDays(group, week, month);
  if (!days) return null;
  const minutes = times.map((time) => (time ? time.hour * 60 + time.minute : 0));
  return {
    days,
    times: unique(minutes).map((value) => ({ hour: Math.floor(value / 60), minute: value % 60 })),
  };
}

const ADDED = new RegExp(
  String.raw`^(?:\[\[(?<link>[^[\]]+)\]\]|「(?<name>[^「」[\]]+)」)\s*` +
    String.raw`(?:(?:の|に)\s*(?:新しい)?\s*ページ|の?型のページ|に)?[がを]?\s*` +
    '(?:追加された|追加した|作成された|作成した|作られた|作った|できた|増えた)(?:ら|とき|時)[には]?。?$',
  'u',
);

/** 「[[本]]にページが追加されたら」と書いてあれば、その型の名前。違えばnull。 */
export function parseAdded(source: string): string | null {
  const { link, name } = source.normalize('NFKC').trim().match(ADDED)?.groups ?? {};
  return (link ?? name)?.trim() || null;
}

/** 「いつ」の欄に、候補から入れる文字。 */
export const whenAdded = (type: string) => `[[${type}]]にページが追加されたら`;

function parseTime(text: string, daily: string) {
  const match = text.match(
    /^(?<part>\D*)(?<hour>\d+)(?:時(?:(?<minute>\d+)分|(?<half>半))?|:(?<clock>\d+))$/u,
  );
  const { part = '', hour: hourText, minute: minuteText, half, clock } = match?.groups ?? {};
  let hour = Number(hourText);
  const minute = half ? 30 : Number(minuteText ?? clock ?? 0);
  const isLate =
    ['午後', '夕方', '夜'].includes(part) ||
    (part === '昼' && hour < 6) ||
    (!part && ['毎晩', '毎夕'].includes(daily));
  if (isLate && hour < 12) hour += 12;
  return hour <= 23 && minute <= 59 ? { hour, minute } : null;
}

function parseDays(group = '', week = '', month = ''): Schedule['days'] | null {
  if (group) return { every: 'week', on: group === '平日' ? [1, 2, 3, 4, 5] : [0, 6] };
  if (week) {
    const letters = [...week.replace(/曜日?/gu, '')].filter((letter) => WEEKDAYS.includes(letter));
    return { every: 'week', on: unique(letters.map((letter) => WEEKDAYS.indexOf(letter))) };
  }
  if (month) {
    const dates = unique([...month.matchAll(/\d+/g)].map(([date]) => Number(date)));
    return dates.every((date) => date >= 1 && date <= 31) ? { every: 'month', on: dates } : null;
  }
  return { every: 'day' };
}

const unique = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);

const fromMonday = (days: number[]) => days.toSorted((a, b) => ((a + 6) % 7) - ((b + 6) % 7));

/** 承認する人に見せる、読み取った結果。 */
export function describeSchedule({ days, times }: Schedule): string {
  const clock = times
    .map(({ hour, minute }) => `${hour}:${String(minute).padStart(2, '0')}`)
    .join('と');
  switch (days.every) {
    case 'day':
      return `毎日${clock}`;
    case 'week':
      return days.on.join() === '1,2,3,4,5'
        ? `平日の${clock}`
        : `毎週${fromMonday(days.on)
            .map((day) => WEEKDAYS[day])
            .join('・')}曜の${clock}`;
    case 'month':
      return `毎月${days.on.map((date) => `${date}日`).join('と')}の${clock}`;
  }
}

/** afterより後で、最初に働く時刻。時刻は、timeZoneの時計で読む。 */
export function nextRunAt({ days, times }: Schedule, after: Date, timeZone: string): Date {
  const today = localDate(after, timeZone);
  // 毎月の予定でも、31日先までには必ず1回ある。
  for (let offset = 0; offset <= 62; offset++) {
    const date = new Date(Date.UTC(today.year, today.month - 1, today.day + offset));
    if (!isOn(days, date)) continue;
    for (const { hour, minute } of times) {
      const at = toInstant(date, hour, minute, timeZone);
      if (at > after) return at;
    }
  }
  throw new Error('次に働く時刻が見つかりません');
}

function isOn(days: Schedule['days'], date: Date): boolean {
  if (days.every === 'day') return true;
  if (days.every === 'week') return days.on.includes(date.getUTCDay());
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  return days.on.some((day) => Math.min(day, last) === date.getUTCDate());
}

function localDate(instant: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(instant);
  const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    asUtc: Date.UTC(
      read('year'),
      read('month') - 1,
      read('day'),
      read('hour'),
      read('minute'),
      read('second'),
    ),
  };
}

/** その土地の時計で書いた時刻を、世界共通の時刻に直す。夏時間の切り替わりでも、1時間以上はずれない。 */
function toInstant(date: Date, hour: number, minute: number, timeZone: string): Date {
  const wanted = date.getTime() + (hour * 60 + minute) * 60_000;
  let guess = wanted;
  for (let round = 0; round < 2; round++) {
    guess = wanted - (localDate(new Date(guess), timeZone).asUtc - guess);
  }
  return new Date(guess);
}

export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
