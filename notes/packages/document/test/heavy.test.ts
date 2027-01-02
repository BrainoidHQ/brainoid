import { describe, expect, it } from 'vitest';
import {
  convertCosensePage,
  formatMarkdown,
  imageSource,
  noteFileName,
  parseMarkdown,
  readNoteFile,
  scanReferences,
} from '../src/index.ts';
import { arrangeLines, type Format, type Line, rowLine, textLine } from '../src/lines.ts';
import { MarkdownStream } from '../src/markdown-stream.ts';
import { createDocument, leastSizeOf, readDocument } from '../src/server.ts';
import { random } from './random.ts';

/** 小さな本文から、メモリや時間を使い切らせない。 */

const cellsIn = (lines: readonly Line[]) =>
  lines.reduce((sum, line) => sum + (line.kind === 'row' ? line.aligns.length : 0), 0);

/** 見出しだけが長く、ほかの行は1つのセルしかない表。 */
const sparse = (width: number, height: number) =>
  [
    `|${' a |'.repeat(width)}`,
    `|${' --- |'.repeat(width)}`,
    ...Array.from({ length: height - 1 }, () => '| b |'),
  ].join('\n');

describe('1行だけが長い表', () => {
  it('ふつうの大きさなら、ほかの行の列も、そろえる', () => {
    expect(cellsIn(parseMarkdown(sparse(50, 100)))).toBe(5_000);
  });

  it('大きければ、足りない列を足さない。書き出しても、読み込んでも、増えない', () => {
    const markdown = sparse(2_000, 2_000);
    const lines = parseMarkdown(markdown);
    expect(cellsIn(lines)).toBe(2_000 + 1_999);
    const written = formatMarkdown(lines);
    expect(written.length).toBeLessThan(markdown.length * 2);
    expect(parseMarkdown(written)).toEqual(lines);
  });

  it('見出しが短くても、いちばん長い行の列は失わない', () => {
    const rows = Array.from({ length: 2_000 }, () => rowLine([[{ text: 'b', formats: [] }]]));
    const long = rowLine(Array.from({ length: 2_000 }, () => [{ text: 'a', formats: [] }]));
    const lines = arrangeLines([...rows, long]);
    expect(cellsIn(lines)).toBe(2_000 + 1_999 + 2_000);
    expect(parseMarkdown(formatMarkdown(lines))).toEqual(lines);
  });

  it('いくつもの表に分けても、合わせて数える', () => {
    const markdown = Array.from({ length: 200 }, () => sparse(90, 90)).join('\n\nあ\n\n');
    expect(cellsIn(parseMarkdown(markdown))).toBeLessThan(10_000 + 200 * 180);
  });

  it('AIの返事の中でも、増えない', () => {
    const stream = new MarkdownStream();
    const steps = [...stream.push(sparse(2_000, 2_000)), ...stream.end()];
    const lines = steps.flatMap((step) => (step.type === 'line' ? step.line : []));
    expect(cellsIn(lines)).toBeLessThan(10_000 + 4_000);
  });
});

describe('同じ記号が続く、長い行', () => {
  const SIZE = 100_000;
  const many = (unit: string, size = SIZE) => unit.repeat(size / unit.length);
  const roundTrip = (text: string) => formatMarkdown(parseMarkdown(text));
  const cosense = (text: string) => convertCosensePage({ title: '題', lines: ['題', text] });
  const formatted = (count: number, formats: (index: number) => Format[]) =>
    formatMarkdown([
      {
        ...textLine(''),
        spans: Array.from({ length: count }, (_, index) => ({
          text: 'a',
          formats: formats(index),
        })),
      },
    ]);

  // 長さの2乗の時間がかかるものは、この長さで何秒もかかる。
  it.each<[string, () => unknown]>([
    ['閉じない書式', () => roundTrip(`${many('_a ')}${many(' b*')}`)],
    ['何重にも入れ子になった書式', () => roundTrip(`${many('*a ')}${many(' b*')}`)],
    [
      '閉じないコード',
      () => roundTrip(Array.from({ length: 400 }, (_, n) => '`'.repeat(n + 1)).join('a')),
    ],
    ['長さの合わないコードの記号', () => roundTrip(`${many('`` ` a ')}\`\`\``)],
    ['` だけの行', () => roundTrip(`a${many('`')}`)],
    ['~ だけの行', () => roundTrip(`${many('~')}\``)],
    ['囲みの後の空白', () => roundTrip(`\`\`\`${many(' ')}\``)],
    ['表のセルの空白', () => roundTrip(`|a${many(' ')}b|\n|---|`)],
    ['表の下の空白', () => roundTrip(`a|b\n${many(' ')}x`)],
    ['URLの終わりの句読点', () => scanReferences(`https://a${many('.')}a`)],
    [
      '切り替わり続ける書式',
      () =>
        formatted(60_000, (n) =>
          n % 2 ? ['bold', 'italic'] : ['strikethrough', 'bold', 'italic'],
        ),
    ],
    ['ファイルの項目の空白', () => readNoteFile(`---\na${many(' ')}\n---\n`)],
    ['ファイルの値の空白', () => readNoteFile(`---\na:${many(' ')}\u2028\n---\n`)],
    ['ファイルの並びの空白', () => readNoteFile(`---\na:\n- ${many(' ')}\u2028\n---\n`)],
    ['ファイルの名前の、途中の点', () => noteFileName(`${many('. ')}a`)],
    ['画像のURLの区切り', () => imageSource(`https://a/wiki/${many('a:')}/b.png`)],
    ['返事の、閉じないリンク', () => new MarkdownStream().push(many('[a]('))],
    ['Cosenseの、閉じない角かっこ', () => cosense(many('['))],
    ['Cosenseの、入れ子の角かっこ', () => cosense(`${many('[* ', 60_000)}a${many(']', 20_000)}`)],
    ['Cosenseの、リンクの中の空白', () => cosense(`[a${many(' ')}x]`)],
  ])('%s', (_name, run) => {
    const started = performance.now();
    run();
    expect(performance.now() - started).toBeLessThan(2_500);
  });
});

describe('本文の大きさの見積もり', () => {
  it('作った本文より、大きく見積もることはない', () => {
    const next = random(20261231);
    const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] as T;
    const PIECES = [
      ...['a', '**b**', '*c*', '`d`', '[[e]]', '[[f.icon]]', '@AI', '@[[g]]', 'https://h.example'],
      ...['![](https://i.example)', '[j](https://k.example)', ' ', '\n', '\n- ', '\n# ', '\n> '],
      ...['\n\n|a|b|\n|-|-|\n|c|\n', '\n```\n', '\n1. ', '\n- [ ] '],
    ];
    for (let i = 0; i < 300; i++) {
      const markdown = Array.from({ length: 1 + next() * 40 }, () => pick(PIECES)).join('');
      const lines = parseMarkdown(markdown);
      const { length } = createDocument(lines);
      expect(leastSizeOf(lines), JSON.stringify(markdown)).toBeLessThanOrEqual(length);
    }
  });

  it('リンクばかりの長い行も、本文にできる', () => {
    const markdown = '[[a]] '.repeat(3_000).trim();
    const started = performance.now();
    const state = createDocument(parseMarkdown(markdown));
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(formatMarkdown(readDocument(state))).toBe(markdown);
  });
});
