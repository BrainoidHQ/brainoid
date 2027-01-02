import { describe, expect, it } from 'vitest';
import {
  linkFiles,
  linkStored,
  noteFileName,
  unlinkFiles,
  unlinkStored,
} from '../src/file-links.ts';
import { fileUrl, formatMarkdown, type Line, parseMarkdown } from '../src/index.ts';
import { random } from './random.ts';

const find = (title: string) => ({ title, file: noteFileName(title) });
const link = (markdown: string) => linkFiles(markdown, find);

describe('ファイル名', () => {
  it.each([
    ['A/B: テスト?', 'A_B_ テスト_.md'],
    ['.env', '_env.md'],
    ['終わり. ', '終わり_.md'],
    ['index', 'index_.md'],
    ['LOG', 'LOG_.md'],
    ['index 2', 'index 2.md'],
    ['長'.repeat(200), `${'長'.repeat(80)}.md`],
  ])('%s', (title, file) => {
    expect(noteFileName(title)).toBe(file);
  });
});

describe('ファイルへのリンク', () => {
  it.each([
    ['[[銀河鉄道の夜]]を読む', '[銀河鉄道の夜](銀河鉄道の夜.md)を読む'],
    ['**[[a_b *c*]]**', '**[a\\_b \\*c\\*](a_b%20_c_.md)**'],
    ['[[100% (改)]] [[C#]]', '[100% (改)](100%25%20%28改%29.md) [C#](C%23.md)'],
    ['@[[調べもの係]] ＠[[係]]', '@[調べもの係](調べもの係.md) ＠[係](係.md)'],
    ['![[図]]', '\\![図](図.md)'],
    ['[[index]]', '[index](index_.md)'],
    ['| [[あ|い]]', '| [あ\\|い](あ_い.md)'],
    [
      '| [[a\\|b]] | `[[c]]` |\n| --- | :-: |\n| [[d\\|e]] | |',
      '| [a\\|b](a_b.md) | `[[c]]` |\n| --- | :-: |\n| [d\\|e](d_e.md) | |',
    ],
  ])('%s', (markdown, linked) => {
    expect(link(markdown)).toBe(linked);
    expect(unlinkFiles(linked)).toBe(markdown.replace('![[', '\\![['));
  });

  it('コード、アイコン、ほかのプロジェクト、Webのリンクは、そのまま残す', () => {
    const markdown = [
      '`[[a]]` ``[[`b`]]`` [[alice.icon]] [[/ほか/ノート]] [x](https://e.com/a.md)',
      '```md',
      '[[c]]',
      '```',
      '  - ~~~',
      '    [[d]]',
      '    ~~~',
    ].join('\n');
    expect(link(markdown)).toBe(markdown);
    expect(unlinkFiles(markdown)).toBe(markdown);
    expect(link('```\n[[a]]\n```\n[[b]]')).toBe('```\n[[a]]\n```\n[b](b.md)');
  });

  it('改名したノートには、今の名前でつなぐ。表記が違うだけなら、書いたままにする', () => {
    const renamed = () => ({ title: '新しい名前', file: '新しい名前.md' });
    expect(linkFiles('[[古い名前]]', renamed)).toBe('[新しい名前](新しい名前.md)');
    expect(linkFiles('[[ＡＢＣ]]', () => ({ title: 'abc', file: 'abc.md' }))).toBe(
      '[ＡＢＣ](abc.md)',
    );
    expect(unlinkFiles('[ＡＢＣ](abc.md)')).toBe('[[ＡＢＣ]]');
  });

  it('同じ名前のファイルに付いた番号は、読むときに無視する', () => {
    expect(unlinkFiles('[a/b](a_b%20%282%29.md)')).toBe('[[a/b]]');
  });

  it('見せる名前と行き先が違うリンクは、読み替えない', () => {
    for (const markdown of ['[こちら](a.md)', '[a](b/a.md)', '[a](a.png)', '[a](%E0.md)']) {
      expect(unlinkFiles(markdown)).toBe(markdown);
    }
  });

  it('でたらめな本文でも、元に戻る', () => {
    const pieces = [
      ...[
        '[[ノート]]',
        '[[a_b*c*]]',
        '[[x (2)]]',
        '[[a|b]]',
        '[[c\\d]]',
        '[[&amp;]]',
        '[[ 広い  ]]',
      ],
      ...['@[[係]]', '[[a.icon]]', '[[/p/q]]', '[[', ']]', '[', ']', '(', ')', '!', '@', '\\', '`'],
      ...[
        '``',
        '*',
        '**',
        '~~',
        '_',
        '|',
        ' ',
        '文字',
        'abc',
        'https://e.com/a_b',
        '- ',
        '> ',
        '#',
      ],
    ];
    const next = random(20261230);
    const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] as T;
    for (let run = 0; run < 3_000; run++) {
      const lines = Array.from({ length: 1 + Math.floor(next() * 4) }, (): Line => {
        const text = Array.from({ length: Math.floor(next() * 8) }, () => pick(pieces)).join('');
        const formats = pick([[], [], ['bold'], ['code'], ['italic', 'strikethrough']] as const);
        const spans = text ? [{ text, formats }] : [];
        const indent = Math.floor(next() * 3);
        const kind = pick(['text', 'text', 'quote', 'code'] as const);
        return kind === 'code' ? { kind, language: '', indent, spans } : { kind, indent, spans };
      });
      const markdown = formatMarkdown(lines);
      expect(parseMarkdown(unlinkFiles(link(markdown)))).toEqual(parseMarkdown(markdown));
    }
  });
});

describe('一緒に書き出した画像', () => {
  const id = '0198c0de-0000-7000-8000-00000000000a';
  const other = '0198c0de-0000-7000-8000-00000000000b';
  const url = fileUrl(id);
  const path = 'files/旅 (1).jpg';
  const save = (markdown: string) => linkStored(markdown, (one) => (one === id ? path : null));
  const load = (markdown: string) => unlinkStored(markdown, (one) => (one === path ? id : null));

  it.each([
    [`![](${url})`, '![](files/旅%20%281%29.jpg)'],
    [`図は![空 \\*](${url})。`, '図は![空 \\*](files/旅%20%281%29.jpg)。'],
    [`| ![a\\|b](${url}) |\n| --- |`, '| ![a\\|b](files/旅%20%281%29.jpg) |\n| --- |'],
    [`[写真](${url})`, '[写真](files/旅%20%281%29.jpg)'],
  ])('%s', (markdown, saved) => {
    expect(save(markdown)).toBe(saved);
    expect(load(saved)).toBe(markdown.replace('\\*', '*'));
  });

  it('一緒に書き出していない画像と、コードの中は、そのまま残す', () => {
    for (const markdown of [
      `![](${fileUrl(other)})`,
      `\`![](${url})\``,
      `\`\`\`\n![](${url})\n\`\`\``,
      '![](https://e.com/a.png)',
    ]) {
      expect(save(markdown)).toBe(markdown);
    }
  });

  it('ほかの道具の書き方も読み、外部のURLは、ファイルを探さない', () => {
    const asked: string[] = [];
    const find = (one: string) => {
      asked.push(one);
      return one.endsWith('.png') ? id : null;
    };
    expect(unlinkStored('![図](../images/a%20b.png "題")', find)).toBe(`![図](${url})`);
    expect(unlinkStored('![](<images/a b.png>)', find)).toBe(`![](${url})`);
    expect(unlinkStored('[](a.png)', find)).toBe(`[a.png](${url})`);
    expect(unlinkStored('![](a.txt) ![](https://e.com/a.png) ![](//e.com/a.png)', find)).toBe(
      '![](a.txt) ![](https://e.com/a.png) ![](//e.com/a.png)',
    );
    expect([...new Set(asked)]).toEqual(['../images/a b.png', 'images/a b.png', 'a.png', 'a.txt']);
  });
});
