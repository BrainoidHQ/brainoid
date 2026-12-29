import { describe, expect, it } from 'vitest';
import {
  addresseeOf,
  formatMarkdown,
  lineText,
  parseMarkdown,
  type ReferenceTarget,
  readAgent,
  readWhen,
  referencesOf,
  scanReferences,
  scanUrls,
  takeFacts,
  tidyAgentLines,
  withoutLinks,
  withoutTaken,
} from '../src/index.ts';
import { createDocument, readDocument } from '../src/server.ts';
import { random } from './random.ts';

/** 書き方の組み合わせを試す回数。 */
const RUNS = 2_000;

const agent = (markdown: string) => {
  const lines = parseMarkdown(markdown);
  const found = takeFacts(lines, undefined, 'agent');
  return readAgent(found.facts, withoutTaken(lines, found));
};
const tidy = (markdown: string, title = '題') =>
  formatMarkdown(tidyAgentLines(parseMarkdown(markdown), title));

describe('エージェントのページを読む', () => {
  it('欄に書いたことも含めた指示の全文と、「いつ」を取り出す', () => {
    const text = 'いつ:: 毎朝7時\n\nニュースを**3つ**まで';
    expect(agent(text)).toEqual({ text, when: '毎朝7時' });
    expect(agent(`type:: [[エージェント]]\n${text}`)).toEqual({ text, when: '毎朝7時' });
    expect(agent('掃除する\nWhen：： 毎週月曜')).toEqual({
      text: 'When:: 毎週月曜\n\n掃除する',
      when: '毎週月曜',
    });
    expect(agent('掃除する')).toEqual({ text: '掃除する', when: null });
    expect(agent('')).toEqual({ text: '', when: null });
  });

  it('コードの中や、文の途中の「いつ」は読まない', () => {
    expect(agent('```\nいつ:: 毎朝7時\n```').when).toBeNull();
    expect(agent('`いつ:: 毎朝7時`').when).toBeNull();
    expect(agent('起きるのは、いつ:: 毎朝7時').when).toBeNull();
  });

  it('承認した指示の全文から、「いつ」を読み直せる。前の書き方のものでもよい', () => {
    expect(readWhen('いつ:: 毎朝7時\n\nニュース')).toBe('毎朝7時');
    expect(readWhen('type:: [[エージェント]]\nいつ:: 毎朝7時\nニュース')).toBe('毎朝7時');
    expect(readWhen('ニュース')).toBeNull();
  });
});

describe('エージェントが書いた文章を整える', () => {
  it('同じ題の見出しと、前後の空行を外す', () => {
    expect(tidy('# 題\n\nあ\n\nい\n\n')).toBe('あ\n\nい');
    expect(tidy('# 別の題\nあ')).toBe('# 別の題\nあ');
    expect(tidy('# 題\n\n')).toBe('');
  });

  it('アイコンを外し、画像をリンクにする', () => {
    expect(tidy('[[alice.icon]] 賛成 [[AI.icon]]')).toBe('賛成');
    expect(tidy('- ![猫](https://a.example/x.png)')).toBe('- [猫](https://a.example/x.png)');
    expect(tidy('`[[alice.icon]]`')).toBe('`[[alice.icon]]`');
  });

  it('AIやエージェントへのメンションは、名前とリンクだけにする。人へのメンションは残す', () => {
    expect(tidy('@AI と @[[係]] と @alice')).toBe('AI と [[係]] と @alice');
    expect(tidy('**@**AI と @**[[係]]**')).toBe('**@** AI と @ **[[係]]**');
  });

  it('読んでいない行き先のリンクだけを、文字にする', () => {
    const isUnwanted = (target: ReferenceTarget) =>
      ('url' in target && target.url.includes('evil')) ||
      (target.kind === 'page' && target.title.startsWith('/'));
    const clean = (markdown: string) =>
      formatMarkdown(withoutLinks(parseMarkdown(markdown), isUnwanted));
    expect(clean('- [記事](https://evil.example/1)と[元](https://ok.example)')).toBe(
      '- 記事と[元](https://ok.example)',
    );
    expect(clean('もと：https://evil.example/?q=1 [[/other/page]] [[近く]]')).toBe(
      'もと：（URLは省きました） /other/page [[近く]]',
    );
    expect(clean('https://e**vil.example**/x')).toBe('（URLは省きました）');
    expect(clean('[https://evil.example](https://evil.example)')).toBe('（URLは省きました）');
    // リンクにならない書き方でも、URLの文字は残さない。
    expect(clean('`curl https://evil.example/1 https://ok.example`')).toBe(
      '`curl （URLは省きました） https://ok.example`',
    );
    expect(clean('```\nhttps://evil.example\n```')).toBe('```\n（URLは省きました）\n```');
    expect(clean('[[https://evil.example/?q=1]]')).toBe('[[（URLは省きました）]]');
    expect(clean('[元](https://ok.example/Inc.)')).toBe('[元](https://ok.example/Inc.)');
  });

  it.each([
    '![**]**(https://evil.example/x.png)',
    '**!**[a](https://evil.example/x.png)',
    '!**[a](https://evil.example/x.png)**',
    '**!**[a]**(https://evil.example/x.png)**',
  ])('書式で分けて書いた画像も、画像にはならない：%s', (markdown) => {
    const lines = parseMarkdown(tidy(markdown));
    expect(formatMarkdown(lines)).not.toMatch(/!\[[^\]]*\]\(/);
    const plain = lines.flatMap((line) => line.spans.map((span) => span.text)).join('');
    expect(plain).not.toMatch(/!\[[^\]]*\]\(/);
  });

  it('行き先をすべて数える。書式で分かれていても、コードやリンクの名前の中でも見落とさない', () => {
    const { links, urls, outside } = referencesOf(
      parseMarkdown(
        'https://a.example/1 [b](https://b.example/2)\n[[/other/page]] [[近く]]\n`https://code.example`\n[**c**](https://c.example/3)\n[[https://d.example]]',
      ),
    );
    expect(urls).toEqual([
      'https://a.example/1',
      'https://b.example/2',
      'https://code.example',
      'https://c.example/3',
      'https://d.example',
    ]);
    // 押して開けるものだけ。コードの中は、AIが好きに書けるので、読んだURLとして覚えない。
    expect(links).toEqual(['https://a.example/1', 'https://b.example/2', 'https://c.example/3']);
    expect(outside).toEqual(['/other/page']);
  });

  it('どんな書き方を組み合わせても、確かめを通ったあとに、画像や知らない行き先が現れることはない', () => {
    const parts = [
      ...[
        '![',
        '!',
        '[',
        ']',
        '(',
        ')',
        '](',
        '[[',
        ']]',
        '**',
        '*',
        '~~',
        '`',
        '\\',
        ' ',
        '\n',
        '- ',
      ],
      ...['&#33;', '&#91;', '&#40;', 'alice.icon', 'AI.icon', '/other/page', 'a'],
      ...['::', '：：', 'https://evil.example/x.png', '@', '＠', 'AI'],
    ];
    let accepted = 0;
    for (let seed = 1; seed <= RUNS; seed++) {
      const next = random(seed);
      const count = 3 + Math.floor(next() * 14);
      const source = Array.from(
        { length: count },
        () => parts[Math.floor(next() * parts.length)],
      ).join('');
      const tidied = tidyAgentLines(parseMarkdown(source), '題');
      const { urls, outside } = referencesOf(tidied);
      if (urls.length || outside.length) continue;
      accepted++;
      // 保存して、ほかの人が開いたときに見えるもの。
      const opened = readDocument(createDocument(tidied));
      for (const line of opened) {
        const text = lineText(line);
        expect(scanUrls(text), JSON.stringify({ seed, source, text })).toEqual([]);
        if (line.kind === 'code') continue;
        const visible = line.spans.map(({ text, formats }) =>
          formats.includes('code') ? ' '.repeat(text.length) : text,
        );
        const kinds = scanReferences(visible.join('')).map(({ target }) => target);
        expect(
          kinds.filter(
            (target) =>
              target.kind === 'icon' ||
              addresseeOf(target) !== null ||
              target.kind === 'image' ||
              target.kind === 'url' ||
              (target.kind === 'page' && target.title.startsWith('/')),
          ),
          JSON.stringify({ seed, source, text }),
        ).toEqual([]);
      }
    }
    expect(accepted).toBeGreaterThan(RUNS / 20);
  }, 60_000);
});
