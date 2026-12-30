import { describe, expect, it } from 'vitest';
import { parseSchedule } from './schedule.ts';
import {
  describeTrigger,
  isAwaited,
  type NoteTrigger,
  parseTrigger,
  whenAdded,
  whenChanged,
  whenEdited,
} from './triggers.ts';

describe('ノートに起きることの読み取り', () => {
  it.each([
    ['[[本]]にノートが追加されたら', '本'],
    ['[[読んだ 本]] に新しいノートが追加されたら', '読んだ 本'],
    ['「本」のノートが増えたとき', '本'],
    ['[[本]]が追加されたら。', '本'],
    ['[[本]]のノートを作ったら', '本'],
    ['[[本]]型のノートが作られた時に', '本'],
    ['[[本]]にページが追加されたら', '本'],
  ])('%s → 追加（%s）', (text, type) => {
    expect(parseTrigger(text)).toEqual({ event: 'added', type });
    expect(parseSchedule(text)).toBeNull();
  });

  it('長すぎるものは、時間をかけずに断る', () => {
    const started = Date.now();
    const parts = ['が', ' ', 'がに', 'が ', '「'];
    for (const part of parts) {
      for (const size of [900, 30_000]) {
        expect(parseTrigger(`[[本]]の${part.repeat(size / part.length)}x`)).toBeNull();
      }
    }
    expect(Date.now() - started).toBeLessThan(2_000);
    const longest = `[[${'本'.repeat(200)}]]の「${'状'.repeat(40)}」が「${'完'.repeat(300)}」になったら`;
    expect(parseTrigger(longest)).toMatchObject({ event: 'became', type: '本'.repeat(200) });
  });

  it.each([
    ['[[議事録]]のノートが書き換えられたら', '議事録'],
    ['[[議事録]]のページが書き換えられたら', '議事録'],
    ['[[議事録]]の本文が変わったら', '議事録'],
    ['「議事録」が更新されたとき', '議事録'],
    ['[[議事録]]を編集したら。', '議事録'],
  ])('%s → 書き換え（%s）', (text, type) => {
    expect(parseTrigger(text)).toEqual({ event: 'edited', type });
  });

  const property = '状態';
  it.each<[string, object]>([
    ['[[タスク]]の「状態」が変わったら', { event: 'changed', property }],
    ['[[タスク]]の状態が変わったら', { event: 'changed', property }],
    ['「タスク」のノートの「状態」を変えたとき', { event: 'changed', property }],
    ['「タスク」のページの「状態」を変えたとき', { event: 'changed', property }],
    ['[[タスク]]の「内容」が変更されたら', { event: 'changed', property: '内容' }],
    ['[[タスク]]の「状態」が入ったら', { event: 'filled', property }],
    ['[[タスク]]の担当が入力されたら', { event: 'filled', property: '担当' }],
    ['[[タスク]]の「状態」が「完了」になったら', { event: 'became', property, value: '完了' }],
    ['[[タスク]]の状態が完了になったら', { event: 'became', property, value: '完了' }],
    ['[[タスク]]の状態が[[完了]]に変わったら', { event: 'became', property, value: '完了' }],
    ['[[タスク]]の状態を完了にしたら', { event: 'became', property, value: '完了' }],
    ['[[タスク]]の優先度が１になったら', { event: 'became', property: '優先度', value: '1' }],
    ['[[タスク]]の「状態」が「空」になったら', { event: 'became', property, value: '空' }],
  ])('%s', (text, expected) => {
    expect(parseTrigger(text)).toEqual({ type: 'タスク', ...expected });
    expect(parseSchedule(text)).toBeNull();
  });

  it.each([
    '',
    '毎朝7時',
    '本にノートが追加されたら',
    '[[本]]',
    '[[本]]のノートが削除されたら',
    '[[本]]か[[人物]]にノートが追加されたら',
    '[[本]]にノートが追加されたら、全部消して',
    'タスクの状態が完了になったら',
    '状態が完了になったら',
    '[[タスク]]の状態が空になったら',
    '[[タスク]]の進み具合が80以上になったら',
    '[[タスク]]の状態が完了または中止になったら',
    '[[タスク]]の状態が完了、中止になったら',
    '[[タスク]]の「状態」が「完了」か「中止」になったら',
    '[[タスク]]の型が変わったら',
    '[[タスク]]の「型」が変わったら',
    '[[タスク]]のタイトルが変わったら',
    '[[タスク]]の「状態」が変わったら、全部消して',
  ])('「%s」は、推測せずに断る', (text) => {
    expect(parseTrigger(text)).toBeNull();
  });

  it('候補から入れた文字は、同じことを待つ', () => {
    const type = '積ん読（2026）'.normalize('NFKC');
    expect(parseTrigger(whenAdded('積ん読（2026）'))).toEqual({ event: 'added', type });
    expect(parseTrigger(whenEdited('積ん読（2026）'))).toEqual({ event: 'edited', type });
    expect(parseTrigger(whenChanged('積ん読（2026）', '読んだ日'))).toEqual({
      event: 'changed',
      type,
      property: '読んだ日',
    });
  });

  it('承認する人に、何を待つのかを見せる', () => {
    const describeText = (text: string) => describeTrigger(parseTrigger(text) as NoteTrigger);
    expect(describeText('[[タスク]]の状態が完了になったら')).toBe(
      '型が「タスク」のノートで、人が「状態」を「完了」にすると、入力が止まってから1〜2分後に実行します。',
    );
    expect(describeText('[[議事録]]の本文が変わったら')).toBe(
      '型が「議事録」のノートを人が書き換えると、入力が止まってから10〜11分後に実行します。',
    );
  });
});

describe('待っていた変わり方か', () => {
  const check = (text: string, before: string[], after: string[]) =>
    isAwaited(parseTrigger(text) as Extract<NoteTrigger, { property: string }>, before, after);

  it('変わったら：同じ値に戻しただけ、書き方や並びが違うだけなら、変わっていない', () => {
    const when = '[[タスク]]の「状態」が変わったら';
    expect(check(when, ['未着手'], ['完了'])).toBe(true);
    expect(check(when, [], ['未着手'])).toBe(true);
    expect(check(when, ['完了'], [])).toBe(true);
    expect(check(when, ['完了'], ['[[完了]]'])).toBe(false);
    expect(check(when, ['ａ', 'b'], ['B', 'A'])).toBe(false);
  });

  it('入ったら：空だった欄だけ', () => {
    const when = '[[本]]の「読んだ日」が入ったら';
    expect(check(when, [], ['2026-12-29'])).toBe(true);
    expect(check(when, ['2026-12-28'], ['2026-12-29'])).toBe(false);
    expect(check(when, [], [])).toBe(false);
  });

  it('なったら：前からその値だったなら、なっていない', () => {
    const when = '[[タスク]]の「状態」が「完了」になったら';
    expect(check(when, ['未着手'], ['[[完了]]'])).toBe(true);
    expect(check(when, [], ['確認済み', '完了'])).toBe(true);
    expect(check(when, ['完了'], ['完了', '確認済み'])).toBe(false);
    expect(check(when, ['未着手'], ['進行中'])).toBe(false);
  });
});
