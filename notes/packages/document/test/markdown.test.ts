import { describe, expect, it } from 'vitest';
import { FORMATS, formatMarkdown, type Line, parseMarkdown, type Span } from '../src/index.ts';
import { arrangeLines, joinSpans, normalizeSpans, rowLine, textLine } from '../src/lines.ts';
import { finishedLength } from '../src/markdown.ts';
import { ALIGNS, type Align } from '../src/nodes.ts';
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

  it('チェックリストを読む', () => {
    const source = '- [ ] まだ\n  - [x] 済み\n- [ ] ';
    expect(parseMarkdown(source)).toEqual([
      { kind: 'task', isDone: false, indent: 1, spans: [span('まだ')] },
      { kind: 'task', isDone: true, indent: 2, spans: [span('済み')] },
      { kind: 'task', isDone: false, indent: 1, spans: [] },
    ]);
    expect(formatMarkdown(parseMarkdown(source))).toBe(source);
    expect(parseMarkdown('- [X] 大文字')).toMatchObject([{ kind: 'task', isDone: true }]);
    // 一覧の行でなければ、ただの文字。
    expect(parseMarkdown('[ ] かっこ')).toEqual([textLine('[ ] かっこ')]);
    expect(formatMarkdown([textLine('[ ] かっこ', 1)])).toBe('- \\[ ] かっこ');
  });

  it('番号付きリストを読む。番号は、並びの先頭から数え直す', () => {
    const number = (start: number, indent: number, body: string): Line => ({
      kind: 'number',
      start,
      indent,
      spans: [span(body)],
    });
    expect(parseMarkdown('1. 一\n1. 二\n   - 中\n   - 中\n1. 三\n\n8) 八\n9) 九\n10) 十')).toEqual([
      number(1, 1, '一'),
      number(2, 1, '二'),
      textLine('中', 2),
      textLine('中', 2),
      number(3, 1, '三'),
      textLine(''),
      number(8, 1, '八'),
      number(9, 1, '九'),
      number(10, 1, '十'),
    ]);
    // ほかの道具でも親子に見えるように、下の段は、番号の幅だけ字下げする。
    const nested = '9. 九\n10. 十\n    1. 中\n       - 奥\n11. 十一\n    - 中';
    expect(formatMarkdown(parseMarkdown(nested))).toBe(nested);
    expect(parseMarkdown(nested).map((line) => line.indent)).toEqual([1, 1, 2, 3, 1, 2]);
    // 空白2つや4つで字下げした書き方も、下の段になる。
    for (const spaces of ['  ', '    ', '\t']) {
      expect(parseMarkdown(`1. 上\n${spaces}- 下`)[1]).toEqual(textLine('下', 2));
    }
  });

  it('番号に見えるただの文字は、番号付きリストにならない', () => {
    for (const body of ['1. 文字', '2026.', '3) 文字']) {
      expect(parseMarkdown(formatMarkdown([textLine(body)]))).toEqual([textLine(body)]);
    }
    expect(formatMarkdown([textLine('1. 文字')])).toBe('1\\. 文字');
    expect(parseMarkdown('3.14 と 1.文字')).toEqual([textLine('3.14 と 1.文字')]);
  });

  it('区切り線を読む', () => {
    const divider: Line = { kind: 'divider', indent: 0, spans: [] };
    for (const source of ['---', '***', '___', '- - -', '* * *', '-----']) {
      expect(parseMarkdown(`上\n${source}\n下`)).toEqual([textLine('上'), divider, textLine('下')]);
    }
    // `---` と書くと、ほかの道具では、上の行が見出しになる。
    expect(formatMarkdown([textLine('上'), divider])).toBe('上\n***');
    expect(formatMarkdown([textLine('上'), textLine('---'), textLine('=')])).toBe('上\n\\---\n\\=');
  });

  it('表を読む。前後の空の行は、本文の行にならない', () => {
    const source = [
      '上',
      '',
      '| 項目 | 値段 | 数 |',
      '| --- | :---: | ---: |',
      '| **りんご** | `a\\|b` | 1 |',
      '| [[ノート\\|x]] | | 2 |',
      '',
      '下',
    ].join('\n');
    const aligns = ['none', 'center', 'right'] as const;
    expect(parseMarkdown(source)).toEqual([
      textLine('上'),
      rowLine([[span('項目')], [span('値段')], [span('数')]], aligns),
      rowLine([[span('りんご', 'bold')], [span('a|b', 'code')], [span('1')]], aligns),
      rowLine([[span('[[ノート|x]]')], [], [span('2')]], aligns),
      textLine('下'),
    ]);
    expect(formatMarkdown(parseMarkdown(source))).toBe(source);
  });

  it('一覧の中の表は、上の行の中身として字下げする', () => {
    const source = ['1. 上', '', '   | a |', '   | --- |', '   | 1 |', '', '   - 下', '2. 次'].join(
      '\n',
    );
    expect(parseMarkdown(source).map(({ kind, indent }) => [kind, indent])).toEqual([
      ['number', 1],
      ['row', 1],
      ['row', 1],
      ['text', 2],
      ['number', 1],
    ]);
    expect(formatMarkdown(parseMarkdown(source))).toBe(source);
  });

  it('ほかの道具で書いた表も読む', () => {
    const cells = (markdown: string) =>
      parseMarkdown(markdown).map((line) => line.spans.map(({ text }) => text).join(''));
    expect(cells('a|b\n-|-\n1|2\n3')).toEqual(['a\tb', '1\t2', '3']);
    // 足りないセルは空にし、余ったセルは捨てない。
    expect(cells('|a|b|\n|:-|-:|\n|1|\n|1|2|3|')).toEqual(['a\tb\t', '1\t\t', '1\t2\t3']);
    // 続けて並ぶ表は、別の表のまま。
    const two = '| a |\n| --- |\n\n| b |\n| --- |';
    expect(parseMarkdown(two).map((line) => line.kind)).toEqual(['row', 'text', 'row']);
    expect(parseMarkdown(formatMarkdown(parseMarkdown(two)))).toEqual(parseMarkdown(two));
    // 列の数が合わない、線がない、一覧の中、コードの中は、表ではない。
    for (const source of [
      '| a | b |\n| --- |',
      '| a | b |',
      '- | a |\n| --- |',
      '```\n| a |\n| --- |\n```',
    ]) {
      expect(parseMarkdown(source).some((line) => line.kind === 'row')).toBe(false);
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
      '\\|',
      '>',
      '1. ',
      '2) ',
      '[ ] ',
      '[x]',
      '---',
      '=',
      ':-:',
      '***',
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
    const table = (): Line[] => {
      const aligns = Array.from({ length: 1 + pick(3) }, () => ALIGNS[pick(4)] as Align);
      const indent = pick(4);
      return Array.from({ length: 1 + pick(3) }, () => rowLine(aligns.map(spans), aligns, indent));
    };
    const line = (): Line => {
      const indent = pick(4);
      const kind = next();
      if (kind < 0.05) return { kind: 'divider', indent: 0, spans: [] };
      if (kind < 0.2)
        return { kind: 'number', start: pick(120), indent: indent + 1, spans: spans() };
      if (kind < 0.3) {
        return { kind: 'task', isDone: next() < 0.5, indent: indent + 1, spans: spans() };
      }
      if (kind < 0.35) return textLine('');
      if (kind < 0.42) return { kind: 'quote', indent, spans: spans() };
      if (kind < 0.8) return { kind: 'text', indent, spans: spans() };
      if (kind < 0.9) {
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
      const lines = arrangeLines(
        // 続いた行は1つの表になるので、表の次には、ほかの行を置く。
        Array.from({ length: 1 + pick(5) }, () =>
          next() < 0.15 ? [...table(), line()] : [line()],
        ).flat(),
      );
      const markdown = formatMarkdown(lines);
      expect(parseMarkdown(markdown), JSON.stringify(markdown)).toEqual(lines);
      // 途中まで届いた文章も、届いた分の読み方は、あとから変わらない。
      const finished = finishedLength(markdown.slice(0, pick(markdown.length + 1)));
      if (finished === 0) continue;
      const early = parseMarkdown(markdown.slice(0, finished - 1));
      expect(lines.slice(0, early.length), JSON.stringify(markdown)).toEqual(early);
    }
  }, 30_000);
});
