import { describe, expect, it } from 'vitest';
import { convertCosensePage, formatMarkdown } from '../src/index.ts';

const convert = (...lines: string[]) =>
  formatMarkdown(convertCosensePage({ title: '題', lines: ['題', ...lines] }));

describe('Cosenseからの取り込み', () => {
  it('リンク、タグ、アイコン、他プロジェクト', () => {
    expect(convert('[宮沢賢治]の本 #読書 と[kota.icon*2]と[/other/page]')).toBe(
      '[[宮沢賢治]]の本 [[読書]] と[[kota.icon]][[kota.icon]]と[[/other/page]]',
    );
  });

  it('装飾。二重かっこは太字で、リンクではない', () => {
    expect(convert('[[太字]]と[* 太]と[/ 斜]と[- 消]と[*/ [リンク]の両方]と[_ 下線]')).toBe(
      '**太字**と**太**と*斜*と~~消~~と***[[リンク]]の両方***と下線',
    );
  });

  it('引用', () => {
    expect(convert('> 一つめ', ' >[本]')).toBe('> 一つめ\n- > [[本]]');
  });

  it('URLと画像', () => {
    const id = '0123456789abcdef0123456789abcdef';
    expect(
      convert(`[https://example.com 名前]`, `[名前 https://example.com]`, '[https://example.com]'),
    ).toBe('[名前](https://example.com)\n[名前](https://example.com)\nhttps://example.com');
    expect(convert(`[https://gyazo.com/${id}]`, '[https://e.com/a.png]')).toBe(
      `![](https://gyazo.com/${id}/raw)\n![](https://e.com/a.png)`,
    );
  });

  it('箇条書き、コード、表', () => {
    expect(
      convert(
        ' 一段',
        '\t　二段',
        'code:main.py',
        ' def f():',
        '   return [1]',
        '次',
        ' code:js',
        '  a()',
        'table:表',
        ' a\t[b]',
        ' 1\t2',
        '終わり',
        '',
      ),
    ).toBe(
      [
        '- 一段',
        '  - 二段',
        'main.py',
        '```py',
        'def f():',
        '  return [1]',
        '```',
        '次',
        '- ```js',
        '  a()',
        '  ```',
        '表',
        '',
        '| a | [[b]] |',
        '| --- | --- |',
        '| 1 | 2 |',
        '',
        '終わり',
      ].join('\n'),
    );
  });

  it('コードの中と、読めない記法は、文字のまま残す', () => {
    expect(convert('`[a]` [$ x^2] [] [N35.6,E139.7,Z10]')).toBe(
      '`[a]` $x^2$ [] [N35.6,E139.7,Z10]',
    );
  });

  it('行ごとの情報が付いた書き出しも読める', () => {
    const lines = [{ text: '題' }, { text: ' [a]' }];
    expect(formatMarkdown(convertCosensePage({ title: '題', lines }))).toBe('- [[a]]');
  });
});
