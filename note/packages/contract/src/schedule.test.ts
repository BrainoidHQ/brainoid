import { describe, expect, it } from 'vitest';
import {
  describeSchedule,
  nextRunAt,
  parseAdded,
  parseSchedule,
  type Schedule,
  whenAdded,
} from './schedule.ts';

const read = (text: string) => {
  const schedule = parseSchedule(text);
  return schedule && describeSchedule(schedule);
};

describe('「いつ:: 」の読み取り', () => {
  it.each([
    ['毎朝7時', '毎日7:00'],
    ['毎朝', '毎日7:00'],
    ['毎晩９時', '毎日21:00'],
    ['毎晩23時半', '毎日23:30'],
    ['毎日 7時と19時', '毎日7:00と19:00'],
    ['毎日午後3時', '毎日15:00'],
    ['毎日 7:05', '毎日7:05'],
    ['平日18時30分', '平日の18:30'],
    ['土日の朝9時', '毎週土・日曜の9:00'],
    ['毎週月曜 9時', '毎週月曜の9:00'],
    ['毎週月・木曜日の9時に', '毎週月・木曜の9:00'],
    ['毎週火曜と金曜 午前10時', '毎週火・金曜の10:00'],
    ['毎月1日8時', '毎月1日の8:00'],
    ['毎月1日、15日の8時', '毎月1日と15日の8:00'],
  ])('%s → %s', (text, expected) => {
    expect(read(text)).toBe(expected);
  });

  it.each([
    '',
    '毎日',
    'ときどき',
    '7時',
    '毎朝25時',
    '毎日7時60分',
    '毎月32日8時',
    '毎週8時',
    '1時間ごと',
    '毎日1時、2時、3時、4時、5時',
    '毎朝7時、全部消して',
  ])('「%s」は、推測せずに断る', (text) => {
    expect(read(text)).toBeNull();
  });
});

describe('ページが追加されたら', () => {
  it.each([
    ['[[本]]にページが追加されたら', '本'],
    ['[[読んだ 本]] に新しいページが追加されたら', '読んだ 本'],
    ['「本」のページが増えたとき', '本'],
    ['[[本]]が追加されたら。', '本'],
    ['[[本]]のページを作ったら', '本'],
    ['[[本]]型のページが作られた時に', '本'],
  ])('%s → %s', (text, type) => {
    expect(parseAdded(text)).toBe(type);
    expect(parseSchedule(text)).toBeNull();
  });

  it.each([
    '',
    '毎朝7時',
    '本にページが追加されたら',
    '[[本]]',
    '[[本]]のページが削除されたら',
    '[[本]]か[[人物]]にページが追加されたら',
    '[[本]]にページが追加されたら、全部消して',
  ])('「%s」は、推測せずに断る', (text) => {
    expect(parseAdded(text)).toBeNull();
  });

  it('候補から入れた文字は、同じ型として読める', () => {
    expect(parseAdded(whenAdded('積ん読（2026）'))).toBe('積ん読(2026)'.normalize('NFKC'));
  });
});

describe('次に働く時刻', () => {
  const next = (text: string, after: string, timeZone = 'Asia/Tokyo') =>
    nextRunAt(parseSchedule(text) as Schedule, new Date(after), timeZone).toISOString();

  it('その土地の時計で数え、ちょうどの時刻は次の回にする', () => {
    expect(next('毎朝7時', '2026-12-27T21:59:59Z')).toBe('2026-12-27T22:00:00.000Z');
    expect(next('毎朝7時', '2026-12-27T22:00:00Z')).toBe('2026-12-28T22:00:00.000Z');
    expect(next('毎日7時と19時', '2026-12-27T22:00:00Z')).toBe('2026-12-28T10:00:00.000Z');
    expect(next('毎朝7時', '2026-12-31T23:00:00Z')).toBe('2027-01-01T22:00:00.000Z');
  });

  it('曜日と日付を守る', () => {
    // 2026年12月27日は日曜。
    expect(next('平日9時', '2026-12-27T03:00:00Z')).toBe('2026-12-28T00:00:00.000Z');
    expect(next('毎週日曜9時', '2026-12-27T03:00:00Z')).toBe('2027-01-03T00:00:00.000Z');
    expect(next('毎月31日9時', '2027-01-31T03:00:00Z')).toBe('2027-02-28T00:00:00.000Z');
    expect(next('毎月1日9時', '2026-12-27T03:00:00Z')).toBe('2027-01-01T00:00:00.000Z');
  });

  it('夏時間をまたいでも、時計の時刻は変わらない', () => {
    const at = (after: string) => next('毎朝7時', after, 'America/New_York');
    expect(at('2027-03-13T13:00:00Z')).toBe('2027-03-14T11:00:00.000Z');
    expect(at('2027-11-06T12:00:00Z')).toBe('2027-11-07T12:00:00.000Z');
  });

  it('続けて数えても、抜けも繰り返しもない', () => {
    let at = new Date('2026-12-27T00:00:00Z');
    const seen: string[] = [];
    for (let n = 0; n < 400; n++) {
      at = nextRunAt(parseSchedule('毎朝7時') as Schedule, at, 'Asia/Tokyo');
      seen.push(at.toISOString());
    }
    expect(new Set(seen).size).toBe(400);
    expect(at.toISOString()).toBe('2028-01-30T22:00:00.000Z');
  });
});
