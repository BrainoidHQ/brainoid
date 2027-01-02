import { describe, expect, it } from 'vitest';
import {
  foldText,
  gramsOf,
  gramsToFind,
  makeSnippet,
  searchTerms,
} from '../../core/src/notes/folding.ts';

const show = (body: string, query: string) =>
  makeSnippet(body, searchTerms(query))
    .map(({ text, hit }) => (hit ? `<${text}>` : text))
    .join('');

describe('検索の文字', () => {
  it('全角と半角、大文字と小文字、濁点の書き方が違っても、同じ文字になる', () => {
    expect(foldText('ＴｙｐｅＳｃｒｉｐｔ')).toBe('typescript');
    expect(foldText('ｶﾞｷﾞ ガギ')).toBe('ガギ ガギ');
    expect(foldText('か\u3099')).toBe('が');
    expect(searchTerms('　夏目　漱石 夏目 ')).toEqual(['夏目', '漱石']);
  });

  it('探す数は、必ず探される数に含まれる。プロジェクトが違えば、ほとんど重ならない', () => {
    const text = foldText('吾輩は猫である。TypeScript 5.9 😀絵文字\nIIのiiI');
    const grams = new Set(gramsOf('a', text));
    for (const term of ['猫', '吾輩は猫', 'script', '5.9', '😀絵', 'ii']) {
      for (const gram of gramsToFind('a', term)) expect(grams.has(gram), term).toBe(true);
    }
    const other = gramsOf('b', text).filter((gram) => grams.has(gram));
    expect(other.length).toBeLessThan(3);
    for (const gram of grams) expect(gram).toBe(gram | 0);
  });

  it('見つかった行の前後を、元の表記のまま見せる', () => {
    expect(show('はじめの行\n作者はＪａｍｅｓです', 'james')).toBe('作者は<Ｊａｍｅｓ>です');
    expect(show('ｶﾞﾗｽの靴', 'ガラス')).toBe('<ｶﾞﾗｽ>の靴');
    expect(show('猫と犬と猫', '猫 犬')).toBe('<猫>と<犬>と<猫>');
    expect(show('ない', '猫')).toBe('ない');
    expect(show('', '猫')).toBe('');
    const long = `${'あ'.repeat(500)}猫${'い'.repeat(500)}`;
    const shown = show(long, '猫');
    expect(shown).toContain('<猫>');
    expect(shown.length).toBeLessThan(130);
  });
});
