import { describe, expect, it } from 'vitest';
import { FORMATS, formatMarkdown, type Line, parseMarkdown, type Span } from '../src/index.ts';
import { joinSpans, normalizeSpans, textLine } from '../src/lines.ts';
import { random } from './random.ts';

const span = (text: string, ...formats: Span['formats']): Span => ({ text, formats });
const text = (indent: number, ...spans: Span[]): Line => ({ kind: 'text', indent, spans });

describe('Markdownの読み込み', () => {
  it('段落、箇条書き、見出し、コードを行にする', () => {
    const source = [
      '# 見出し',
      '',
      '本文です。',
      '- 一段目',
      '  - 二段目',
      '    * 三段目',
      '```ts',
      'const a = 1;',
      '',
      '  indented();',
      '```',
      '- ```sh',
      '  ls',
      '  ```',
    ].join('\n');
    expect(parseMarkdown(source)).toEqual([
      { kind: 'heading', level: 1, indent: 0, spans: [span('見出し')] },
      textLine(''),
      textLine('本文です。'),
      textLine('一段目', 1),
      textLine('二段目', 2),
      textLine('三段目', 3),
      { kind: 'code', language: 'ts', indent: 0, spans: [span('const a = 1;')] },
      { kind: 'code', language: 'ts', indent: 0, spans: [] },
      { kind: 'code', language: 'ts', indent: 0, spans: [span('  indented();')] },
      { kind: 'code', language: 'sh', indent: 1, spans: [span('ls')] },
    ]);
    expect(formatMarkdown(parseMarkdown(source))).toBe(source.replace('* 三段目', '- 三段目'));
  });

  it('引用を行にする。ただの文字の「>」は、引用にならない', () => {
    const source = '> **一**\n- > 二\n> > 三';
    expect(parseMarkdown(source)).toEqual([
      { kind: 'quote', indent: 0, spans: [span('一', 'bold')] },
      { kind: 'quote', indent: 1, spans: [span('二')] },
      { kind: 'quote', indent: 0, spans: [span('> 三')] },
    ]);
    expect(formatMarkdown(parseMarkdown(source))).toBe(source);
    expect(formatMarkdown([textLine('> 文字')])).toBe('\\> 文字');
    expect(parseMarkdown('\\> 文字')).toEqual([textLine('> 文字')]);
  });

  it('書式を読む。日本語の句読点の隣でも効く', () => {
    expect(parseMarkdown('**「太字」**の、*斜め*と~~消し~~と`code`')).toEqual([
      text(
        0,
        span('「太字」', 'bold'),
        span('の、'),
        span('斜め', 'italic'),
        span('と'),
        span('消し', 'strikethrough'),
        span('と'),
        span('code', 'code'),
      ),
    ]);
    expect(parseMarkdown('__太__ _斜_ snake_case_name 2 * 3 * 4')).toEqual([
      text(
        0,
        span('太', 'bold'),
        span(' '),
        span('斜', 'italic'),
        span(' snake_case_name 2 * 3 * 4'),
      ),
    ]);
  });

  it('参照の中の記号は、書式として読まない', () => {
    const source = '[[a*b*c]] と https://example.com/a_b_c と [x](https://e.com/_y_)';
    expect(parseMarkdown(source)).toEqual([textLine(source)]);
    expect(formatMarkdown([textLine(source)])).toBe(source);
  });

  it('表や番号つきの一覧は、文字のまま残る', () => {
    for (const source of ['| a | b |\n| --- | --- |', '1. 一つ目\n2. 二つ目', '---']) {
      expect(formatMarkdown(parseMarkdown(source))).toBe(source);
    }
  });
});

describe('でたらめな本文を書き出して、読み込み直す', () => {
  // 記号、記法のかけら、日本語、絵文字を混ぜる。
  const PIECES = [
    ...[
      '*',
      '**',
      '_',
      '~',
      '~~',
      '`',
      '``',
      '\\',
      '#',
      '- ',
      '+ ',
      '&',
      '&#32;',
      '[',
      ']',
      '(',
      ')',
    ],
    ...[
      '!',
      '[[',
      ']]',
      '[[ノート]]',
      '[[a.icon]]',
      '@',
      '@a_b',
      '@[[a_b]]',
      '[x](https://e.com/a_b)',
      '![](https://e.com/i.png)',
    ],
    ...[
      'https://e.com/x_y~z',
      ' ',
      '  ',
      '\t',
      'abc',
      'a',
      '日本語',
      '。',
      '「',
      '」',
      '👨‍👩‍👧',
      '::',
      '|',
      '>',
      '1. ',
    ],
  ];

  it('同じ行に戻る', () => {
    const next = random(20261227);
    const pick = (n: number) => Math.floor(next() * n);
    const word = () =>
      Array.from({ length: 1 + pick(4) }, () => PIECES[pick(PIECES.length)]).join('');
    const spans = () =>
      normalizeSpans(
        Array.from({ length: pick(5) }, () => {
          return span(word(), ...FORMATS.filter(() => next() < 0.25));
        }),
      );
    const line = (): Line => {
      const indent = pick(4);
      const kind = next();
      if (kind < 0.1) return { kind: 'quote', indent, spans: spans() };
      if (kind < 0.7) return { kind: 'text', indent, spans: spans() };
      if (kind < 0.85) {
        const level = (1 + pick(3)) as 1 | 2 | 3;
        return { kind: 'heading', level, indent, spans: spans() };
      }
      const language = ['', 'ts', 'c++'][pick(3)] ?? '';
      return {
        kind: 'code',
        language,
        indent,
        spans: joinSpans([span(next() < 0.2 ? '' : word())]),
      };
    };

    for (let i = 0; i < 20_000; i++) {
      const lines = Array.from({ length: 1 + pick(5) }, line);
      const markdown = formatMarkdown(lines);
      expect(parseMarkdown(markdown), JSON.stringify(markdown)).toEqual(lines);
    }
  }, 30_000);
});
