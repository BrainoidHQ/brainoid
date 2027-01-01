import { describe, expect, it } from 'vitest';
import {
  fileIdOf,
  fileUrl,
  formatMarkdown,
  imageSource,
  imageText,
  parseMarkdown,
  readImage,
  scanReferences,
} from '../src/index.ts';

const id = 'a'.repeat(32);

describe('画像のURL', () => {
  it.each([
    ['https://e.com/a.png', 'https://e.com/a.png'],
    ['https://e.com/a.JPG?w=200&h=300', 'https://e.com/a.JPG?w=200&h=300'],
    ['https://e.com/a_(1).webp#top', 'https://e.com/a_(1).webp#top'],
    [`https://gyazo.com/${id}`, `https://gyazo.com/${id}/raw`],
    [`https://i.gyazo.com/${id}.png`, `https://i.gyazo.com/${id}.png`],
    [
      'https://commons.wikimedia.org/wiki/Special:FilePath/Kenji.jpg',
      'https://commons.wikimedia.org/wiki/Special:FilePath/Kenji.jpg',
    ],
  ])('%s は、画像として読める', (url, source) => {
    expect(imageSource(url)).toBe(source);
  });

  it.each([
    'https://e.com/a',
    'https://e.com/view?file=a.png',
    // 画像を説明するページで、画像そのものではない。
    'https://commons.wikimedia.org/wiki/File:Kenji.jpg',
    'https://ja.wikipedia.org/wiki/%E3%83%95%E3%82%A1%E3%82%A4%E3%83%AB:Kenji.jpg',
    'https://ja.wikipedia.org/wiki/Kenji#/media/File:Kenji.jpg',
    // httpの画像は、画面に出せない。
    'http://e.com/a.png',
    'https://e.com/a.png と、続きの文',
    'a.png',
  ])('%s は、画像とは決めない', (url) => {
    expect(imageSource(url)).toBeNull();
  });

  it('画像の文字にして、読み戻せる', () => {
    expect(imageText('https://e.com/cover?isbn=1')).toBe('![](https://e.com/cover?isbn=1)');
    expect(imageText(`https://gyazo.com/${id}`)).toBe(`![](https://gyazo.com/${id}/raw)`);
    expect(readImage('![](https://e.com/cover?isbn=1)')).toEqual({
      url: 'https://e.com/cover?isbn=1',
      alt: '',
    });
    expect(readImage('![猫](https://e.com/a.png)')?.alt).toBe('猫');
  });

  it.each(['', '宮沢賢治', 'http://e.com/a.png', 'https://e.com/a b', 'javascript:alert(1)'])(
    '画像にできない %s は、画像の文字にしない',
    (text) => expect(imageText(text)).toBeNull(),
  );

  it.each([
    'https://e.com/a.png',
    '図は![](https://e.com/a.png)',
    '![](https://e.com/a.png)。',
    '',
  ])('画像だけでない %s は、画像として読まない', (text) => expect(readImage(text)).toBeNull());
});

describe('入れた画像', () => {
  const stored = '0198c0de-0000-7000-8000-00000000000a';
  const url = fileUrl(stored);

  it('番号で指す画像も、画像として読み書きできる', () => {
    expect(url).toBe(`/files/${stored}`);
    expect(fileIdOf(url)).toBe(stored);
    expect(imageSource(url)).toBe(url);
    expect(imageText(url)).toBe(`![](${url})`);
    expect(readImage(`![猫](${url})`)).toEqual({ url, alt: '猫' });
  });

  it('本文でも、画像とリンクになり、書き出しても変わらない', () => {
    const markdown = `図は![a_b](${url})で、[名前](${url})です`;
    expect(scanReferences(markdown).map(({ target }) => target)).toEqual([
      { kind: 'image', url, alt: 'a_b' },
      { kind: 'url', url },
    ]);
    expect(formatMarkdown(parseMarkdown(markdown))).toBe(markdown);
  });

  it.each([
    url,
    `![](${url}/..)`,
    `![](${url}?a=1)`,
    `![](/files/../${stored})`,
    '![](/files/1)',
    `![](/other/${stored})`,
    `![](//evil.example${url})`,
  ])('ほかの場所を指す %s は、画像にもリンクにもしない', (text) => {
    expect(scanReferences(text)).toEqual([]);
  });
});
