import { $isParagraphNode, type ElementNode } from 'lexical';
import { $createLineNode, $readLine, arrangeLines, lineText, rowLine, type Span } from './lines.ts';
import { isDividerRow, isTableRule, readTableHead } from './markdown-rows.ts';
import {
  $createDividerLineNode,
  $createNumberLineNode,
  $createTaskLineNode,
  type Align,
} from './nodes.ts';
import { $deleteBetween, $lines } from './positions.ts';
import { $syncReferences, maskText } from './reference-sync.ts';
import { scanReferences } from './references.ts';

/**
 * 番号1の形式には、番号付きリスト、チェックリスト、区切り線、表がなく、記号のまま、ふつうの行に書かれていた。
 * それを、その記号の行に変える。Markdownで書き出したときの意味は、変わらない。
 */
export function $adoptNotation(): void {
  $adoptTables();
  const lines = $lines();
  const numbers = findNumbers(lines.map($plainStart));
  for (const [index, line] of lines.entries()) {
    const start = $plainStart(line);
    if (!start) continue;
    const number = numbers.get(index);
    const task = start.indent > 0 && start.text.match(/^\[([ xX])\] +/);
    if (number) $become(line, $createNumberLineNode(number.value), number.mark);
    else if (task) $become(line, $createTaskLineNode(task[1] !== ' '), task[0]);
    else if (!start.indent && start.isWhole && isDivider(start.text)) {
      $become(line, $createDividerLineNode(), start.text);
    }
  }
}

const isDivider = (text: string) => isDividerRow(text) && !/\s/.test(text);

interface Start {
  /** 行の先頭にある、書式のない文字。 */
  text: string;
  isWhole: boolean;
  indent: number;
}

/** ふつうの行の先頭。書式が付いていれば、記号のつもりではないので、空にする。 */
function $plainStart(line: ElementNode): Start | null {
  if (!$isParagraphNode(line)) return null;
  const { spans, indent } = $readLine(line);
  const [first] = spans;
  const isPlain = first !== undefined && !first.formats.length;
  return { text: isPlain ? first.text : '', isWhole: spans.length < 2, indent };
}

/** 記号を消して、行の種類だけを変える。残りの文字は、そのまま引き継ぐ。 */
function $become(line: ElementNode, node: ElementNode, mark: string): void {
  $deleteBetween(line, 0, mark.length);
  line.replace(node, true);
  node.setIndent(line.getIndent());
  $syncReferences(node);
}

interface Numbered {
  value: number;
  mark: string;
}

/**
 * 番号付きリストにする行。番号は並びから数え直されるので、書いてある番号が変わってしまう並びは、
 * 文字のまま残す。「1. 」だけを繰り返したものは、数えてもらうための書き方なので、変える。
 */
function findNumbers(starts: readonly (Start | null)[]): Map<number, Numbered> {
  const found = new Map<number, Numbered>();
  /** 深さごとの、いまの並び。 */
  const open: [number, Numbered][][] = [];
  const close = (depth: number) => {
    for (const run of open.splice(depth)) {
      if (run?.every(([, { value }], index) => value === (run[0]?.[1].value ?? 0) + index)) {
        for (const [index, number] of run) found.set(index, number);
      } else if (run?.every(([, { value }]) => value === 1)) {
        for (const [index, number] of run) found.set(index, number);
      }
    }
  };
  for (const [index, start] of starts.entries()) {
    const [mark, digits] = start?.text.match(/^(\d{1,9})[.)] +/) ?? [];
    const depth = Math.max(1, start?.indent ?? 0);
    if (!start || mark === undefined) {
      close(start?.indent ?? 0);
      continue;
    }
    close(depth + 1);
    open[depth] = [...(open[depth] ?? []), [index, { value: Number(digits), mark }]];
  }
  close(0);
  return found;
}

/** 見出しの行、線の行、と続くところを、表に変える。 */
function $adoptTables(): void {
  const lines = $lines();
  for (let index = 0; index < lines.length; index++) {
    const aligns = $readRule(lines[index], lines[index + 1]);
    const header = lines[index];
    if (!aligns || !header) continue;
    const rows = [header];
    let next = index + 2;
    for (let line = lines[next]; line && $continues(header, line); line = lines[++next]) {
      rows.push(line);
    }
    const table = arrangeLines(
      rows.map((row) => rowLine($splitAtPipes(row), aligns, header.getIndent())),
    );
    for (const [at, row] of rows.entries()) {
      const line = table[at];
      if (line) row.replace($createLineNode(line));
    }
    lines[index + 1]?.remove();
    index = next - 1;
  }
}

/** 2つの行が、表の見出しとその下の線なら、列の寄せ方を返す。 */
function $readRule(header: ElementNode | undefined, rule: ElementNode | undefined): Align[] | null {
  if (!header || !rule || !$isParagraphNode(header) || !$isParagraphNode(rule)) return null;
  const text = lineText($readLine(rule));
  if (!isTableRule(text) || !text.includes('|') || header.getIndent() !== rule.getIndent()) {
    return null;
  }
  const { length } = $splitAtPipes(header);
  return readTableHead(`|${' x |'.repeat(length)}`, text)?.aligns ?? null;
}

const $startsWithPipe = (line: ElementNode) => /^\s*\|/.test(line.getTextContent());

const $continues = (header: ElementNode, line: ElementNode): boolean =>
  $isParagraphNode(line) &&
  line.getIndent() === header.getIndent() &&
  ($startsWithPipe(header) ? $startsWithPipe(line) : $splitAtPipes(line).length > 1);

/** 行を | で分ける。コードやリンクの中の | では分けない。 */
function $splitAtPipes(line: ElementNode): Span[][] {
  const { spans } = $readLine(line);
  const text = spans.map((span) => maskText(span.text, span.formats.includes('code'))).join('');
  const references = scanReferences(text);
  const cuts = [...text.matchAll(/\|/g)]
    .map(({ index }) => index)
    .filter((at) => !references.some(({ start, end }) => start <= at && at < end));
  const parts = [-1, ...cuts].map((cut, index) => ({
    from: cut + 1,
    to: cuts[index] ?? text.length,
  }));
  const isEmpty = (part?: { from: number; to: number }) =>
    part !== undefined && !text.slice(part.from, part.to).trim();
  if (cuts.length && isEmpty(parts[0])) parts.shift();
  if (cuts.length && parts.length > 1 && isEmpty(parts.at(-1))) parts.pop();
  return parts.map(({ from, to }) => $readLine(line, from, to).spans);
}
