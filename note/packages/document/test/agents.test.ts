import { describe, expect, it } from 'vitest';
import {
  formatMarkdown,
  lineText,
  parseMarkdown,
  readAgent,
  referencesOf,
  scanReferences,
  tidyAgentLines,
} from '../src/index.ts';
import { createDocument, readDocument } from '../src/server.ts';
import { random } from './random.ts';

/** 書き方の組み合わせを試す回数。 */
const RUNS = 2_000;

const agent = (markdown: string) => readAgent(parseMarkdown(markdown));
const tidy = (markdown: string, title = '題') =>
  formatMarkdown(tidyAgentLines(parseMarkdown(markdown), title));

describe('エージェントのページを読む', () => {
  it('型の行で見分け、指示の全文と「いつ」を取り出す', () => {
    const text = 'type:: [[エージェント]]\nいつ:: 毎朝7時\n\nニュースを**3つ**まで';
    expect(agent(text)).toEqual({ text, when: '毎朝7時' });
    expect(agent('型:: [[Agent]]\nwhen:: 毎週月曜')).toMatchObject({ when: '毎週月曜' });
    expect(agent('type:: [[本]] [[エージェント]]')).toMatchObject({ when: null });
  });

  it('ただの話題や、コードの中の書き方では、エージェントにならない', () => {
    expect(agent('[[エージェント]]について')).toBeNull();
    expect(agent('関連:: [[エージェント]]')).toBeNull();
    expect(agent('type:: エージェント')).toBeNull();
    expect(agent('```\ntype:: [[エージェント]]\n```')).toBeNull();
    expect(agent('`type:: [[エージェント]]`')).toBeNull();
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

  it('行き先をすべて数える。書式で分かれていても見落とさない', () => {
    const { urls, outside, isAgent } = referencesOf(
      parseMarkdown(
        'https://a.example/1 [b](https://b.example/2)\n[[/other/page]] [[近く]]\n`https://code.example`\n[**c**](https://c.example/3)',
      ),
    );
    expect(urls).toEqual(['https://a.example/1', 'https://b.example/2', 'https://c.example/3']);
    expect(outside).toEqual(['/other/page']);
    expect(isAgent).toBe(false);
    for (const text of [
      'type:: [[エージェント]]',
      '型:: [[**agent**]]',
      '**type**:: [[エージェント]]',
    ]) {
      expect(referencesOf(parseMarkdown(text)).isAgent, text).toBe(
        readAgent(parseMarkdown(text)) !== null,
      );
    }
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
      ...['type', '型', '::', '：：', 'エージェント', 'agent', 'https://evil.example/x.png'],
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
      const { urls, outside, isAgent } = referencesOf(tidied);
      if (urls.length || outside.length || isAgent) continue;
      accepted++;
      // 保存して、ほかの人が開いたときに見えるもの。
      const opened = readDocument(createDocument(tidied));
      for (const line of opened) {
        const text = lineText(line);
        if (line.kind === 'code') continue;
        const visible = line.spans.map(({ text, formats }) =>
          formats.includes('code') ? ' '.repeat(text.length) : text,
        );
        const kinds = scanReferences(visible.join('')).map(({ target }) => target);
        expect(
          kinds.filter(
            (target) =>
              target.kind === 'icon' ||
              target.kind === 'image' ||
              target.kind === 'url' ||
              (target.kind === 'page' && target.title.startsWith('/')),
          ),
          JSON.stringify({ seed, source, text }),
        ).toEqual([]);
      }
      expect(readAgent(opened), JSON.stringify({ seed, source })).toBeNull();
    }
    expect(accepted).toBeGreaterThan(RUNS / 20);
  }, 60_000);
});
