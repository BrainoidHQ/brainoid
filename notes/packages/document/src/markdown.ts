import {
  arrangeLines,
  type Format,
  type HeadingLevel,
  joinSpans,
  type Line,
  lineText,
  normalizeSpans,
  type RowLine,
  rowLine,
  type Span,
  splitCells,
  takeWhile,
  textLine,
} from './lines.ts';
import {
  BULLET,
  closingFence,
  FENCE,
  formatTable,
  isBlankRow,
  isDividerRow,
  isTableBody,
  isTableRule,
  mayStartTable,
  Nesting,
  readTableHead,
  type SplitRow,
  splitCellTexts,
  splitIndent,
  stripIndent,
  type TableHead,
} from './markdown-rows.ts';
import { matchReference, scanReferences } from './references.ts';

export { closingFence, FENCE, splitIndent } from './markdown-rows.ts';

/**
 * 本文とMarkdownの行き来。
 *
 * formatMarkdownで書き出したものは、parseMarkdownで必ず同じ行に戻る
 * （test/markdown.test.ts で、でたらめな本文を使って確かめている）。
 * ほかのツールで書かれたMarkdownは、意味を保ったまま行の形にそろえる。
 */

/** 記号で囲む書式。コードだけは中の文字を読み替えないので、別に扱う。 */
type Wrapping = Exclude<Format, 'code'>;

const MARKERS: Record<Wrapping, string> = {
  bold: '**',
  italic: '*',
  strikethrough: '~~',
};

// ---- 書き出し ----

export function formatMarkdown(source: readonly Line[]): string {
  const lines = arrangeLines(source);
  const output: string[] = [];
  const nesting = new Nesting();
  for (let i = 0; i < lines.length; ) {
    const line = lines[i] as Line;
    if (line.kind === 'row') {
      const rows = takeWhile(lines, i, (next) => next.kind === 'row') as RowLine[];
      // 表は、前後を空けないと、隣の行まで表に読まれる。読み込むときは、この1行ずつを除く。
      if (i > 0) output.push('');
      // 一覧の中の表は、上の行の記号の幅だけ字下げして、その行の中身にする。
      const lead = ' '.repeat(nesting.columnOf(line.indent + 1));
      output.push(...formatTable(rows.map(formatRow), line.aligns).map((row) => lead + row));
      i += rows.length;
      if (i < lines.length) output.push('');
      nesting.enter(line.indent);
      continue;
    }
    const marker = line.kind === 'number' ? `${line.start}. ` : BULLET;
    const column = ' '.repeat(nesting.columnOf(line.indent));
    const prefix = line.indent > 0 ? column + marker : '';
    if (!isBlankLine(line)) nesting.enter(line.indent, marker.length);
    if (line.kind !== 'code') {
      output.push(prefix + formatLine(line));
      i++;
      continue;
    }
    const block = takeWhile(lines, i, (next) => belongsTo(line, next));
    const inner = ' '.repeat(prefix.length);
    output.push(...formatCode(line.language, prefix, inner, block.map(lineText)));
    i += block.length;
  }
  return output.join('\n');
}

/** 何も書いていない行。Markdownでは、上の段との関係を切らない。 */
const isBlankLine = (line: Line) => line.kind === 'text' && !line.indent && !lineText(line);

const belongsTo = (block: Line & { kind: 'code' }, line: Line) =>
  line.kind === 'code' && line.language === block.language && line.indent === block.indent;

function formatLine(line: Exclude<Line, { kind: 'code' | 'row' }>): string {
  // `---` は、上の行を見出しにしたり、先頭の前書きと取り違えられたりする。
  if (line.kind === 'divider') return '***';
  // 行頭にあると別の意味になる文字を、ただの文字として残す。
  const text = formatSpans(line.spans).replace(/^[ \t]/, (space) => `&#${space.charCodeAt(0)};`);
  if (line.kind === 'heading') return `${'#'.repeat(line.level)} ${text}`;
  if (line.kind === 'quote') return `> ${text}`;
  const safe = FENCE.test(text) ? SEPARATOR + text : escapeStart(text);
  return line.kind === 'task' ? `[${line.isDone ? 'x' : ' '}] ${safe}` : safe;
}

/** 行頭にあると、箇条書き、番号、チェック、見出し、引用、線、表に読まれる記号を打ち消す。 */
const escapeStart = (text: string): string =>
  isTableRule(text) || /^(?:(?:[-+*]|#{1,6}|\[[ xX]\])(?: |$)|>|(?:-+|=+)[ \t]*$)/.test(text)
    ? `\\${text}`
    : text.replace(/^(\d{1,9})(?=[.)](?: |$))/, '$1\\');

function formatCode(language: string, prefix: string, inner: string, texts: string[]): string[] {
  const longest = Math.max(2, ...texts.map((text) => text.match(/^\s*(`+)/)?.[1]?.length ?? 0));
  const fence = '`'.repeat(longest + 1);
  return [
    `${prefix}${fence}${language}`,
    ...texts.map((text) => (text ? inner + text : '')),
    inner + fence,
  ];
}

/** セルの中の | は、コードやリンクの中でも、\| と書くのが決まり。 */
const formatRow = (row: RowLine): string[] =>
  splitCells(row.spans).map((spans) => formatSpans(spans, true).replaceAll('|', '\\|'));

// 画面には出ず、隣り合う記号を切り離すだけの、Markdownの決まり文句。
export const SEPARATOR = '<!-- -->';

/** isCellなら、あとで | を \| に書き換えても、同じ文字に戻るように書く。 */
function formatSpans(source: readonly Span[], isCell = false): string {
  const spans = normalizeSpans(source);
  const parts = isCell ? spans.flatMap(splitCodeAtPipe) : spans;
  const output = nestSpans(
    parts,
    (format) => MARKERS[format],
    (text) => escapeText(text, { isCell }),
  );
  // `*斜め***太い**` のように記号が続くと、読み手によって切れ目が変わる。
  // 自分で読み直して元に戻らないときだけ、記号を1つずつ区切り、かっこなども打ち消す。
  if (isSame(parseSpans(output), spans)) return output;
  const strict = nestSpans(
    parts,
    (format) => SEPARATOR + MARKERS[format] + SEPARATOR,
    (text) => escapeText(text, { isCell, symbols: /[*`_~[]/g }),
  );
  return strict.replaceAll(SEPARATOR + SEPARATOR, SEPARATOR);
}

const isSame = (a: readonly Span[], b: readonly Span[]) => JSON.stringify(a) === JSON.stringify(b);

/** コードの中の「\|」は、\ を足して打ち消すことができない。間で切って、2つのコードにする。 */
const splitCodeAtPipe = (span: Span): Span[] =>
  span.formats.includes('code')
    ? span.text.split(/(?<=\\)(?=\|)/).map((text) => ({ ...span, text }))
    : [span];

function nestSpans(
  spans: readonly Span[],
  marker: (format: Wrapping) => string,
  toPlain: (text: string) => string,
): string {
  let output = '';
  let open: Wrapping[] = [];
  const lifetimes = measureLifetimes(spans);
  for (const [index, span] of spans.entries()) {
    const wanted = span.formats.filter((format) => format !== 'code');
    // 内側から順に閉じ、続くものは開いたままにする。
    const keep = open.findIndex((format) => !wanted.includes(format));
    const closing = keep === -1 ? [] : open.slice(keep);
    output += closing.reverse().map(marker).join('');
    open = keep === -1 ? open : open.slice(0, keep);
    // 長く続く書式を外側にする。`**太い*斜め*太い**` のように、途中で閉じ直さずに済む。
    const lifetime = (format: Wrapping) => lifetimes[format][index] ?? 0;
    const opening = wanted
      .filter((format) => !open.includes(format))
      .sort((a, b) => lifetime(b) - lifetime(a));
    output += opening.map(marker).join('');
    open = [...open, ...opening];
    if (!span.formats.includes('code')) output += toPlain(span.text);
    else output += (output.endsWith('`') ? SEPARATOR : '') + formatInlineCode(span.text);
  }
  return output + [...open].reverse().map(marker).join('');
}

/** それぞれの書式が、そこからいくつの部分にわたって続くか。後ろから数えて、1度で済ませる。 */
function measureLifetimes(spans: readonly Span[]): Record<Wrapping, number[]> {
  const measure = (format: Wrapping) => {
    const lifetimes: number[] = Array.from({ length: spans.length }, () => 0);
    let lifetime = 0;
    for (let i = spans.length - 1; i >= 0; i--) {
      lifetime = spans[i]?.formats.includes(format) ? lifetime + 1 : 0;
      lifetimes[i] = lifetime;
    }
    return lifetimes;
  };
  return {
    bold: measure('bold'),
    italic: measure('italic'),
    strikethrough: measure('strikethrough'),
  };
}

function formatInlineCode(text: string): string {
  let longest = 0;
  for (const [run] of text.matchAll(/`+/g)) longest = Math.max(longest, run.length);
  const fence = '`'.repeat(longest + 1);
  // 端が ` か空白のときは、間に1つ空白を入れるのがMarkdownの決まり。
  const pad = /^`|`$|^ [\s\S]* $/.test(text) && text.trim() ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** 参照はそのまま、それ以外の部分では、記号に見える文字の前に \ を置く。 */
function escapeText(
  text: string,
  { isCell, symbols = /[*`_]/g }: { isCell: boolean; symbols?: RegExp },
): string {
  const guard = (plain: string) =>
    plain
      .replace(/\\(?=[!-/:-@[-`{-~]|$)/g, '\\\\')
      .replace(symbols, '\\$&')
      .replace(/~(?=~)|(?<=~)~/g, '\\~')
      .replace(/&(?=#\d+;)|<(?=!--)/g, '\\$&');
  let output = '';
  let from = 0;
  for (const { start, end } of scanReferences(text)) {
    if (isCell && text.slice(start, end).includes('\\|')) continue;
    output += guard(text.slice(from, start)) + text.slice(start, end);
    from = end;
  }
  return output + guard(text.slice(from));
}

// ---- 読み込み ----

/**
 * 少しずつ届く文章のうち、続きに何が来ても読み方が変わらない、行の終わりまでの長さ。
 * 囲んだコードは、閉じるまでをひとまとまりにする。表の見出しに見える行と、その前の空の行は、
 * 次の行で読み方が決まる。
 */
export function finishedLength(markdown: string): number {
  let finished = 0;
  let close: RegExp | null = null;
  let table: TableHead | null = null;
  let before: string | null = null;
  for (let from = 0; ; ) {
    const end = markdown.indexOf('\n', from);
    if (end === -1) return finished;
    const row = markdown.slice(from, end);
    from = end + 1;
    if (close) {
      if (!close.test(row)) continue;
      close = null;
      finished = from;
      continue;
    }
    const isInTable: boolean = table !== null && isTableBody(row, table);
    if (!isInTable) table = before === null ? null : readTableHead(before, row);
    before = isInTable || table ? null : row;
    const [, mark] = splitIndent(row).text.match(FENCE) ?? [];
    if (mark && !isInTable) close = closingFence(mark);
    else if (before === null || !(isBlankRow(row) || mayStartTable(row))) finished = from;
  }
}

export function parseMarkdown(markdown: string): Line[] {
  const rows = markdown.replace(/\r\n?/g, '\n').split('\n');
  const lines: Line[] = [];
  const nesting = new Nesting();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] as string;
    if (isBlankRow(row)) {
      lines.push(textLine(''));
      continue;
    }
    const table = readTableHead(row, rows[i + 1]);
    if (table) {
      // 前後の空の行は、表を隣の行と切り離すためのもので、本文の行ではない。
      if (i > 0 && isBlankRow(rows[i - 1] as string) && lines.at(-1)?.kind !== 'row') lines.pop();
      // 続けて並ぶ2つの表が、1つにつながらないようにする。
      if (lines.at(-1)?.kind === 'row') lines.push(textLine(''));
      const indent = nesting.levelOf(splitIndent(row));
      nesting.enter(indent);
      lines.push(parseRow(row, table, indent));
      for (i += 2; i < rows.length && isTableBody(rows[i] as string, table); i++) {
        lines.push(parseRow(rows[i] as string, table, indent));
      }
      if (i < rows.length && !isBlankRow(rows[i] as string)) i--;
      continue;
    }
    const split = splitIndent(row);
    const fence = isDividerRow(row) ? null : split.text.match(FENCE);
    if (!fence) {
      lines.push(parseLine(row, nesting));
      continue;
    }
    const indent = nesting.levelOf(split);
    nesting.enter(indent, split.marker?.width);
    const [, mark = '', info = ''] = fence;
    const close = closingFence(mark);
    const width = split.columns + (split.marker?.width ?? 0);
    const body: string[] = [];
    while (++i < rows.length && !close.test(rows[i] as string)) {
      body.push(stripIndent(rows[i] as string, width));
    }
    for (const code of body.length ? body : ['']) {
      const spans: Span[] = code ? [{ text: code, formats: [] }] : [];
      lines.push({ kind: 'code', language: readLanguage(info), indent, spans });
    }
  }
  return arrangeLines(lines);
}

export const readLanguage = (info: string): string => info.trim().split(/\s+/)[0] ?? '';

/** 表の1行。見出しより長い行も、短い行も、書いてあるとおりに読む。列の数は、あとでそろえる。 */
export const parseRow = (row: string, { aligns }: TableHead, indent: number): RowLine =>
  rowLine(splitCellTexts(row).map(parseSpans), aligns, indent);

export function parseLine(row: string, nesting: Nesting): Line {
  const { line, body, width } = readStart(row, nesting);
  nesting.enter(line.indent, width);
  return { ...line, spans: parseSpans(body) };
}

/** 行頭の記号から、何の行かを決める。bodyは、残りの文字。 */
export function readStart(
  row: string,
  nesting: Nesting,
): { line: Exclude<Line, { kind: 'row' }>; body: string; width?: number | undefined } {
  const split: SplitRow = splitIndent(row);
  const { marker, text } = split;
  const spans: Span[] = [];
  if (isDividerRow(row)) return { line: { kind: 'divider', indent: 0, spans }, body: '' };
  const indent = nesting.levelOf(split);
  const width = marker?.width;
  if (marker?.start !== undefined) {
    return { line: { kind: 'number', start: marker.start, indent, spans }, body: text, width };
  }
  const [task, mark = ''] = (marker && text.match(/^\[([ xX])\](?: +|$)/)) ?? [];
  if (task) {
    const isDone = mark !== ' ';
    return { line: { kind: 'task', isDone, indent, spans }, body: text.slice(task.length), width };
  }
  const [heading, marks = ''] = text.match(/^(#{1,6})(?: +|$)/) ?? [];
  if (heading) {
    const level = Math.min(3, marks.length) as HeadingLevel;
    return {
      line: { kind: 'heading', level, indent, spans },
      body: text.slice(heading.length),
      width,
    };
  }
  const [quote] = text.match(/^> */) ?? [];
  if (quote)
    return { line: { kind: 'quote', indent, spans }, body: text.slice(quote.length), width };
  return { line: { kind: 'text', indent, spans }, body: text, width };
}

interface Token {
  text: string;
  code: boolean;
  /** 書式の記号なら、まだ使われていない数。0なら、すべて書式になった。 */
  left: number;
  marker: '*' | '_' | '~' | null;
  length: number;
  canOpen: boolean;
  canClose: boolean;
}

const ESCAPABLE = /[!-/:-@[-`{-~]/;

export function parseSpans(source: string): Span[] {
  const tokens = tokenize(source);
  const formats = pairMarkers(tokens);
  return joinSpans(
    tokens.map((token, index) => ({
      text: token.marker ? literal(token) : token.text,
      formats: [...(formats[index] ?? []), ...(token.code ? (['code'] as const) : [])],
    })),
  );
}

/** 書式にならなかった記号は、ただの文字に戻す。 */
const literal = ({ marker, left }: Token) => (marker === '~' ? '~~' : (marker ?? '')).repeat(left);

/**
 * 閉じる記号から左へ、対になる開く記号を探す。CommonMarkと同じ手順。
 * 長い行でも時間がかからないように、見つからなかったところは覚えておいて、2度は探さない。
 * 書式の範囲も、始まりと終わりだけを書いておき、最後に1度で広げる。
 */
function pairMarkers(tokens: Token[]): Format[][] {
  const openers: number[] = [];
  /** 同じ種類の閉じる記号が、ここまで探しても見つからなかった、開く記号の番号。 */
  const searched = new Map<string, number>();
  const edges = tokens.map(() => ({ bold: 0, italic: 0, strikethrough: 0 }));
  for (const [index, closer] of tokens.entries()) {
    if (!closer.marker) continue;
    const kind = `${closer.marker}${closer.canOpen}${closer.length % 3}`;
    while (closer.canClose && closer.left > 0) {
      const bottom = searched.get(kind) ?? -1;
      let at = openers.length - 1;
      while (at >= 0 && (openers[at] as number) > bottom) {
        if (canPair(tokens[openers[at] as number] as Token, closer)) break;
        at--;
      }
      const from = openers[at];
      const opener = from === undefined ? undefined : tokens[from];
      if (from === undefined || !opener || from <= bottom) {
        searched.set(kind, openers.at(-1) ?? bottom);
        break;
      }
      const width = opener.left >= 2 && closer.left >= 2 ? 2 : 1;
      const format = closer.marker === '~' ? 'strikethrough' : width === 2 ? 'bold' : 'italic';
      const [start, end] = [edges[from + 1], edges[index]];
      if (start && end) {
        start[format]++;
        end[format]--;
      }
      opener.left -= width;
      closer.left -= width;
      openers.length = opener.left > 0 ? at + 1 : at;
    }
    if (closer.canOpen && closer.left > 0) openers.push(index);
  }
  const depth = { bold: 0, italic: 0, strikethrough: 0 };
  return edges.map((edge) => {
    const formats: Format[] = [];
    for (const format of ['bold', 'italic', 'strikethrough'] as const) {
      depth[format] += edge[format];
      if (depth[format] > 0) formats.push(format);
    }
    return formats;
  });
}

function canPair(opener: Token, closer: Token): boolean {
  if (opener.marker !== closer.marker) return false;
  if (closer.marker === '~') return true;
  const isAmbiguous = opener.canClose || closer.canOpen;
  const isMultiple = (opener.length + closer.length) % 3 === 0;
  return !(isAmbiguous && isMultiple && (opener.length % 3 !== 0 || closer.length % 3 !== 0));
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  const readCode = codeReader(source);
  let plain = '';
  const flush = () => {
    if (plain) tokens.push(plainToken(plain));
    plain = '';
  };

  for (let i = 0; i < source.length; ) {
    const rest = source.slice(i, i + 12);
    const char = source[i] as string;
    const reference = matchReference(source, i);
    const entity = rest.match(/^&#(\d{1,6});/);
    const run = source.slice(i).match(/^(?:\*+|_+|~~)/)?.[0];
    if (char === '\\' && ESCAPABLE.test(source[i + 1] ?? '')) {
      plain += source[i + 1];
      i += 2;
    } else if (char === '`') {
      const code = readCode(i);
      flush();
      tokens.push(code ? { ...plainToken(code.text), code: true } : plainToken(char));
      i = code?.end ?? i + 1;
    } else if (reference) {
      plain += source.slice(i, reference.end);
      i = reference.end;
    } else if (rest.startsWith(SEPARATOR)) {
      flush();
      i += SEPARATOR.length;
    } else if (entity) {
      plain += String.fromCodePoint(Number(entity[1]));
      i += entity[0].length;
    } else if (run) {
      flush();
      tokens.push(markerToken(source, i, run));
      i += run.length;
    } else {
      plain += char;
      i++;
    }
  }
  flush();
  return tokens;
}

const plainToken = (text: string): Token => ({
  text,
  code: false,
  left: 0,
  marker: null,
  length: 0,
  canOpen: false,
  canClose: false,
});

/**
 * 記号が、書式の始まりや終わりになれるか。
 * CommonMarkの決まりは、日本語の句読点の隣で太字が効かないことがあるので、
 * 「空白に接していないか」だけで決める。_ は、単語の途中では使わない。
 */
export function markerToken(source: string, index: number, run: string): Token {
  const before = source[index - 1] ?? ' ';
  const after = source[index + run.length] ?? ' ';
  const inWord = run[0] === '_' && /\w/.test(before) && /\w/.test(after);
  const length = run[0] === '~' ? 1 : run.length;
  return {
    text: run,
    code: false,
    left: length,
    marker: run[0] as '*' | '_' | '~',
    length,
    canOpen: !inWord && !/\s/.test(after),
    canClose: !inWord && !/\s/.test(before),
  };
}

/**
 * この文字の中の、`コード` を読む道具。startは、` のあるところ。閉じていなければnull。
 * ` の並びは、初めに1度だけ調べる。読むたびに終わりまで探すと、長い行で時間がかかる。
 */
export function codeReader(
  source: string,
): (start: number) => { text: string; end: number } | null {
  const ends: number[] = [];
  /** 並びの長さごとの、始まるところ。 */
  const starts = new Map<number, number[]>();
  for (const { 0: run, index } of source.matchAll(/`+/g)) {
    ends.push(index + run.length);
    const same = starts.get(run.length);
    if (same) same.push(index);
    else starts.set(run.length, [index]);
  }
  return (start) => {
    const from = firstFrom(ends, start + 1) ?? start;
    const size = from - start;
    const close = firstFrom(starts.get(size) ?? [], from);
    if (close === undefined) return null;
    const inner = source.slice(from, close);
    const isPadded = /^ [\s\S]* $/.test(inner) && inner.trim() !== '';
    return { text: isPadded ? inner.slice(1, -1) : inner, end: close + size };
  };
}

/** 小さい順に並んだ数の中で、この数以上の、最初のもの。 */
function firstFrom(sorted: readonly number[], least: number): number | undefined {
  let [low, high] = [0, sorted.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((sorted[middle] as number) < least) low = middle + 1;
    else high = middle;
  }
  return sorted[low];
}
