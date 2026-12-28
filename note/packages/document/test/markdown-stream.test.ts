import { describe, expect, it } from 'vitest';
import type { Line } from '../src/index.ts';
import { joinSpans } from '../src/lines.ts';
import { parseMarkdown } from '../src/markdown.ts';
import { MarkdownStream, type StreamStep, settledLength } from '../src/markdown-stream.ts';
import { random as createRandom } from './random.ts';

function replay(steps: readonly StreamStep[]): Line[] {
  const lines: Line[] = [];
  for (const step of steps) {
    if (step.type === 'line') lines.push({ ...step.line, spans: joinSpans(step.line.spans) });
    else {
      const last = lines.at(-1);
      if (!last) throw new Error('行がないのに、続きが来た');
      last.spans = joinSpans([...last.spans, ...step.spans]);
    }
  }
  return lines;
}

function feed(chunks: readonly string[]): StreamStep[] {
  const stream = new MarkdownStream();
  return [...chunks.flatMap((chunk) => stream.push(chunk)), ...stream.end()];
}

const isBlank = (line: Line) => line.kind !== 'code' && !line.spans.length;
const whole = (markdown: string) => parseMarkdown(markdown).filter((line) => !isBlank(line));

describe('少しずつ届くMarkdown', () => {
  it('太字は、閉じるまで待ってから出す', () => {
    const stream = new MarkdownStream();
    const shown = (steps: StreamStep[]) => replay(steps).flatMap((line) => line.spans);
    expect(shown(stream.push('要点は**3'))).toEqual([{ text: '要点は', formats: [] }]);
    expect(stream.push('つ')).toEqual([]);
    expect(stream.push('**です')).toEqual([
      {
        type: 'text',
        spans: [
          { text: '3つ', formats: ['bold'] },
          { text: 'です', formats: [] },
        ],
      },
    ]);
  });

  it('リンクは、途中の形を見せない', () => {
    const stream = new MarkdownStream();
    stream.push('詳しくは');
    expect(stream.push('[[宮沢')).toEqual([]);
    expect(stream.push('賢治]')).toEqual([]);
    expect(stream.push(']へ')).toEqual([
      { type: 'text', spans: [{ text: '[[宮沢賢治]]へ', formats: [] }] },
    ]);
  });

  it('箇条書き、見出し、コードを、行の形で出す', () => {
    const markdown =
      '答えです。\n\n- 1つめ\n  - 中身\n## 例\n```ts\nconst a = 1;\n\nlet b;\n```\n終わり';
    expect(replay(feed([...markdown]))).toEqual(whole(markdown));
    expect(whole(markdown).map((line) => line.kind)).toEqual([
      'text',
      'text',
      'text',
      'heading',
      'code',
      'code',
      'code',
      'text',
    ]);
  });

  it('閉じないまま終わった記号も、文字として残す', () => {
    expect(replay(feed(['5 * 3 は', '**15 で', '[注']))).toEqual(whole('5 * 3 は**15 で[注'));
  });

  it('1文字ずつでも、ふつうの文はほとんど待たせない', () => {
    const text = 'ふつうの文は、届いたところまで、すぐに見せる。';
    const stream = new MarkdownStream();
    for (const [index, character] of [...text].entries()) {
      expect(stream.push(character), `${index}文字目`).toHaveLength(1);
    }
  });

  it('どこで切れて届いても、まとめて読んだときと同じになる', () => {
    const PARTS = [
      '**',
      '*',
      '_',
      '~~',
      '`',
      '``',
      '```',
      '[[',
      ']]',
      '@',
      '@a_',
      '[',
      ']',
      '(',
      ')',
      '!',
      '\\',
      '# ',
      '## ',
      '- ',
      '  ',
      '\n',
      '\n\n',
      'https://a.jp/x_y',
      '[[本]]',
      '[a](https://b.jp/)',
      '&#32;',
      '<!-- -->',
      '😀',
      'あ',
      'い。',
      'word',
      ' ',
      '1. ',
      '著者:: ',
      '>',
      '> ',
      '|',
      '---',
      '~',
      'h',
      '<',
      '&',
    ];
    for (let seed = 1; seed <= 6_000; seed++) {
      const random = createRandom(seed);
      const pick = (count: number) => Math.floor(random() * count);
      const markdown = Array.from({ length: 1 + pick(24) }, () => PARTS[pick(PARTS.length)]).join(
        '',
      );
      const chunks: string[] = [];
      for (let at = 0; at < markdown.length; ) {
        const size = 1 + pick(4);
        chunks.push(markdown.slice(at, at + size));
        at += size;
      }
      // 中身のないコードの囲みは、返事では何も出さない。
      const filled = (lines: Line[]) => lines.filter((line) => line.spans.length);
      expect(filled(replay(feed(chunks))), `${seed}: ${JSON.stringify(markdown)}`).toEqual(
        filled(whole(markdown)),
      );
      expect(settledLength(markdown)).toBeLessThanOrEqual(markdown.length);
    }
  });
});
