import type { Word } from '@brainoid/notes-core';
import { describe, expect, it } from 'vitest';
import { joinParts, type Part, toUtterances } from '../../core/src/recordings/voices.ts';

const say = (speaker: string, from: number, to: number, text = `${speaker}${from}`): Word => ({
  speaker,
  from,
  to,
  text,
});
const speakers = (parts: Part[]) => joinParts(parts).map(({ text, speaker }) => [text, speaker]);

describe('分けて文字にした録音をつなぐ', () => {
  it('重なりで同じ時刻に話していた人を、同じ人とみなす', () => {
    const first = {
      from: 0,
      to: 100,
      words: [say('a', 10, 20), say('b', 80, 84), say('a', 92, 96)],
    };
    // 次の一部では、番号が入れ替わっている。
    const second = {
      from: 78,
      to: 200,
      words: [say('a', 80, 84), say('b', 92, 96), say('a', 120, 125), say('c', 130, 131)],
    };
    expect(speakers([first, second])).toEqual([
      ['a10', '1'],
      ['b80', '2'],
      ['b92', '1'],
      ['a120', '2'],
      ['c130', '3'],
    ]);
  });

  it('重なりで話していなかった人は、新しい人として数える', () => {
    const first = { from: 0, to: 100, words: [say('a', 10, 20)] };
    const second = { from: 90, to: 200, words: [say('a', 120, 125)] };
    expect(speakers([first, second])).toEqual([
      ['a10', '1'],
      ['a120', '2'],
    ]);
  });

  it('重なりの言葉を、2回書かない', () => {
    const words = [say('a', 90, 92), say('a', 93, 94), say('a', 96, 98)];
    const joined = joinParts([
      { from: 0, to: 100, words },
      { from: 90, to: 200, words },
    ]);
    expect(joined.map(({ from }) => from)).toEqual([90, 93, 96]);
  });
});

describe('続けて話したところをまとめる', () => {
  it('人が替わるか、しばらく黙ったら分ける', () => {
    expect(
      toUtterances([
        say('x', 1.5, 2, 'では'),
        say('x', 2, 3, '始めます。'),
        say('y', 3, 4, 'はい'),
        say('y', 7, 8, 'まず'),
      ]),
    ).toEqual([
      { at: 1, speaker: 1, text: 'では始めます。' },
      { at: 3, speaker: 2, text: 'はい' },
      { at: 7, speaker: 2, text: 'まず' },
    ]);
  });

  it('英語の言葉のあいだだけを空ける', () => {
    const words = ['Hello', 'world.', 'これは', 'API', 'です'].map((text, n) =>
      say('x', n, n + 1, text),
    );
    expect(toUtterances(words)[0]?.text).toBe('Hello world.これはAPIです');
  });

  it('長い話は、途中で分ける', () => {
    const words = Array.from({ length: 100 }, (_, n) => say('x', n, n + 1, 'あいうえお'));
    expect(toUtterances(words).map(({ text }) => text.length)).toEqual([200, 200, 100]);
  });
});
