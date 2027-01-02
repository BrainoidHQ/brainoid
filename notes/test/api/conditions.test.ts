import { describe, expect, it } from 'vitest';
import {
  compareValues,
  matches,
  type Operator,
  readAmount,
} from '../../core/src/outside/conditions.ts';

const day = (text: string) => Date.parse(`${text}T00:00:00Z`);

describe('欄の値を読む', () => {
  it.each([
    ['2026年3月1日', '2026-03-01', '2026-03-01'],
    ['[[2026年3月1日]]', '2026-03-01', '2026-03-01'],
    ['2026-03-01', '2026-03-01', '2026-03-01'],
    ['2026/3/1（日）', '2026-03-01', '2026-03-01'],
    ['２０２６年３月', '2026-03-01', '2026-03-31'],
    ['2026-02', '2026-02-01', '2026-02-28'],
    ['2026年', '2026-01-01', '2026-12-31'],
  ])('%s は日付', (text, from, to) => {
    expect(readAmount(text)).toEqual({ kind: 'day', from: day(from), to: day(to) });
  });

  it.each([
    ['4', 4],
    ['4.5/5', 4.5],
    ['★★★★☆', 4],
    ['⭐️⭐️⭐️', 3],
    ['1,200円', 1200],
    ['約３００ページ', 300],
    ['-3', -3],
    ['2026', 2026],
  ])('%s は数', (text, value) => {
    expect(readAmount(text)).toEqual({ kind: 'number', from: value, to: value });
  });

  it.each(['', '宮沢賢治', '2026年2月30日'])('%s は、どちらでもない', (text) => {
    expect(readAmount(text)).toBeNull();
  });
});

describe('条件と比べる', () => {
  const check = (values: string[], op: Operator, value?: string) =>
    matches(values, { property: '欄', op, value });

  it('数の大小', () => {
    expect(check(['4'], 'gte', '4')).toBe(true);
    expect(check(['★★★'], 'gte', '4')).toBe(false);
    expect(check(['10'], 'gt', '9')).toBe(true);
    expect(check(['4.5'], 'lt', '4.5')).toBe(false);
    expect(check(['まだ'], 'lt', '4')).toBe(false);
  });

  it('日付の範囲。年や月だけでも比べられる', () => {
    const in2026 = (value: string) =>
      check([value], 'gte', '2026') && check([value], 'lte', '2026');
    expect(in2026('2026年1月1日')).toBe(true);
    expect(in2026('2026-12-31')).toBe(true);
    expect(in2026('2026年')).toBe(true);
    expect(in2026('2025年12月31日')).toBe(false);
    expect(in2026('2027年1月1日')).toBe(false);
    expect(check(['2026年3月5日'], 'eq', '2026-03')).toBe(true);
    expect(check(['2026'], 'eq', '2026年')).toBe(true);
    // 日付と、年とは読めない数は、比べられない。
    expect(check(['300'], 'lt', '2026-01-01')).toBe(false);
  });

  it('同じ、違う、含む', () => {
    expect(check(['[[宮沢賢治]]'], 'eq', '宮沢賢治')).toBe(true);
    expect(check(['[[夏目漱石]]、[[宮沢賢治]]'], 'eq', '[[宮沢賢治]]')).toBe(true);
    expect(check(['[[夏目漱石]]', '[[宮沢賢治]]'], 'ne', '宮沢賢治')).toBe(false);
    expect(check([], 'ne', '宮沢賢治')).toBe(true);
    expect(check(['ＡＩの本'], 'contains', 'ai')).toBe(true);
    expect(check(['読了'], 'contains', '未読')).toBe(false);
  });

  it('書いてあるか', () => {
    expect(check([' '], 'exists')).toBe(false);
    expect(check([' '], 'missing')).toBe(true);
    expect(check(['4'], 'exists')).toBe(true);
  });
});

describe('並べる', () => {
  const sort = (values: string[], isDescending: boolean) =>
    values
      .map((value) => [value])
      .sort((a, b) => compareValues(a, b, isDescending))
      .flat();

  it('数は大きさで並べ、値のないものは、いつも最後に置く', () => {
    expect(sort(['9', '', '10', '★★'], true)).toEqual(['10', '9', '★★', '']);
    expect(sort(['9', '', '10', '★★'], false)).toEqual(['★★', '9', '10', '']);
  });
  it('日付は、書き方が違っても古い順に並ぶ', () => {
    expect(sort(['2026-03-02', '2026年3月1日', '2025年'], false)).toEqual([
      '2025年',
      '2026年3月1日',
      '2026-03-02',
    ]);
  });
});
