import { describe, expect, it } from 'vitest';
import { addDays, dayLabel, dayOf, dayTitle, isDay, namedDays, readDayTitle } from './days.ts';

describe('日付のノートのタイトル', () => {
  it('日付と行き来できる', () => {
    expect(dayTitle('2027-01-05')).toBe('2027年1月5日');
    expect(readDayTitle('2027年1月5日')).toBe('2027-01-05');
    expect(readDayTitle('2028年2月29日')).toBe('2028-02-29');
  });

  it('同じノートとして開ける書き方なら、全角の数字でも読む', () => {
    expect(readDayTitle(' ２０２７年１２月３１日 ')).toBe('2027-12-31');
  });

  it.each([
    '2027年01月05日',
    '2027年2月29日',
    '2027年13月1日',
    '2027年0月1日',
    '0000年1月1日',
    '2027年1月5日の会議',
    '1月5日',
    '2027-01-05',
    '来週',
    '',
  ])('「%s」は、日付のノートではない', (title) => {
    expect(readDayTitle(title)).toBeNull();
  });
});

describe('日付', () => {
  it('端末の時計の、0時で変わる', () => {
    expect(dayOf(new Date(2027, 0, 1, 0, 0))).toBe('2027-01-01');
    expect(dayOf(new Date(2027, 0, 1, 23, 59))).toBe('2027-01-01');
  });

  it('月や年をまたいで、足し引きできる', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
  });

  it('暦にない日付を見分ける', () => {
    expect(isDay('2027-02-28')).toBe(true);
    for (const text of ['2027-02-30', '2027-1-5', '2027-01-05T00:00', 'today', '']) {
      expect(isDay(text)).toBe(false);
    }
  });

  it('曜日を添えて読める', () => {
    expect(dayLabel('2027-01-01')).toBe('1月1日（金）');
    expect(dayLabel('2027-01-03')).toBe('1月3日（日）');
  });
});

describe('名前で選べる日', () => {
  const nextMonday = (today: string) => namedDays(today)[2]?.day;

  it('今日、明日、来週の月曜', () => {
    expect(namedDays('2027-01-01').map(({ name, day }) => [name, day])).toEqual([
      ['今日', '2027-01-01'],
      ['明日', '2027-01-02'],
      ['来週の月曜', '2027-01-04'],
    ]);
  });

  it('来週の月曜は、日曜なら次の日、月曜なら7日後', () => {
    expect(nextMonday('2027-01-03')).toBe('2027-01-04');
    expect(nextMonday('2027-01-04')).toBe('2027-01-11');
  });
});
