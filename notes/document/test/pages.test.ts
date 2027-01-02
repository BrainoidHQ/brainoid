import { MEMO_MAX, NOTE_TITLE_MAX, noteTitleSchema } from '@brainoid/notes-contract';
import { describe, expect, it } from 'vitest';
import {
  pageKey,
  readPageUrl,
  readShared,
  scanReferences,
  siteOf,
  toPageTitle,
} from '../src/index.ts';

describe('URLを読む', () => {
  it.each([
    ['https://example.com/a?b=1', 'https://example.com/a?b=1'],
    ['読んだ→https://example.com/a。次へ', 'https://example.com/a'],
    ['(https://example.com/a), ほか', 'https://example.com/a'],
    ['https://example.com/a\nhttps://example.com/b', 'https://example.com/a'],
    // どこから来たかを数える印は外し、ほかの書き方は変えない。
    [
      'https://example.com/a?utm_source=x&q=%20あ+b&fbclid=1#here',
      'https://example.com/a?q=%20%E3%81%82+b#here',
    ],
    ['https://youtu.be/abc?si=xyz', 'https://youtu.be/abc'],
    ['https://x.com/a/status/1?s=20&t=xyz', 'https://x.com/a/status/1'],
    ['https://example.com/?s=宮沢', 'https://example.com/?s=%E5%AE%AE%E6%B2%A2'],
    ['https://example.com/a#:~:text=選んだ文', 'https://example.com/a'],
    ['https://me:secret@example.com/', 'https://example.com/'],
    ['javascript:alert(1)', null],
    ['https://', null],
    ['ただの文', null],
  ])('%s', (text, url) => {
    expect(readPageUrl(text)).toBe(url);
  });

  it.each([
    'https://ja.wikipedia.org/wiki/カフェ_(曖昧さ回避)',
    'https://example.com/[[a]]?b=*c*~~d~~|e',
  ])('1つのリンクとして読める形にする：%s', (text) => {
    const url = readPageUrl(text) ?? '';
    expect(scanReferences(url).map(({ target }) => target)).toEqual([{ kind: 'url', url }]);
    expect(pageKey(url)).toBe(pageKey(text));
  });

  it('同じページなら、スマホとパソコンのURLでも、同じとみなす', () => {
    const same = [
      'https://www.example.com/a/?b=1',
      'http://example.com/a?b=1#point',
      'https://m.example.com/a?b=1&utm_source=x',
      '[記事](https://example.com/a?b=1)',
    ];
    expect(new Set(same.map(pageKey)).size).toBe(1);
    const different = [
      'https://example.com/a?b=1',
      'https://example.com/a?b=2',
      'https://example.com/A?b=1',
      'https://example.com/#/a',
      'https://example.com/#/b',
      'https://sub.example.com/a?b=1',
      '文字',
    ];
    expect(new Set(different.map(pageKey)).size).toBe(different.length);
  });

  it('サイトの名前を読む', () => {
    expect(siteOf('https://www.example.com:8080/a')).toBe('example.com:8080');
  });
});

describe('題名を、ノートのタイトルにする', () => {
  it.each([
    ['[速報] 新しい\n 本', '（速報） 新しい 本'],
    ['/dev/null とは', '／dev/null とは'],
    ['長'.repeat(NOTE_TITLE_MAX + 1), `${'長'.repeat(NOTE_TITLE_MAX - 1)}…`],
    [`${'長'.repeat(NOTE_TITLE_MAX - 2)}😀あ`, `${'長'.repeat(NOTE_TITLE_MAX - 2)}…`],
  ])('%j', (text, title) => {
    expect(toPageTitle(text)).toBe(title);
    expect(noteTitleSchema.parse(title)).toBe(title);
  });

  it('後ろに付けるものも含めて、長さに収める', () => {
    const title = toPageTitle('長'.repeat(NOTE_TITLE_MAX), '（example.com）');
    expect(title).toHaveLength(NOTE_TITLE_MAX);
    expect(title).toMatch(/長…（example\.com）$/);
  });
});

describe('共有ボタンから届いた文字を分ける', () => {
  const url = 'https://example.com/a';
  it.each([
    ['そろって届く', { url, title: '題', text: '' }, { url, title: '題', memo: '' }],
    ['URLが本文に入る', { url: '', title: '題', text: url }, { url, title: '題', memo: '' }],
    [
      'URLの前に文がある',
      { url: '', title: '題', text: `"選んだ文"\n${url}` },
      { url, title: '題', memo: '"選んだ文"' },
    ],
    [
      '題名がない',
      { url: '', title: '', text: `投稿の文\n2行目 ${url}` },
      { url, title: '投稿の文', memo: '2行目' },
    ],
    ['本文が題名と同じ', { url, title: '題', text: `題 ${url}` }, { url, title: '題', memo: '' }],
    ['題名の代わりにURL', { url, title: url, text: '' }, { url, title: '', memo: '' }],
    [
      '題名の代わりにサイトの名前',
      { url, title: 'example.com', text: '' },
      { url, title: '', memo: '' },
    ],
    [
      '題名の代わりに、頭のないURL',
      { url, title: 'example.com/a', text: '' },
      { url, title: '', memo: '' },
    ],
    ['ドットのある題名', { url, title: 'Node.js', text: '' }, { url, title: 'Node.js', memo: '' }],
    [
      'URLがない',
      { url: '', title: '', text: 'ただの文' },
      { url: '', title: 'ただの文', memo: '' },
    ],
    ['何もない', { url: '', title: '', text: '' }, { url: '', title: '', memo: '' }],
  ])('%s', (_, shared, page) => {
    expect(readShared(shared)).toEqual(page);
  });

  it('長い文は、ひとことに収まるところまでにする', () => {
    expect(readShared({ url, title: '題', text: '長'.repeat(MEMO_MAX + 1) }).memo).toHaveLength(
      MEMO_MAX,
    );
  });
});
