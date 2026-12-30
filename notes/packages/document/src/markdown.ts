import {
  type Format,
  type HeadingLevel,
  joinSpans,
  type Line,
  lineText,
  normalizeSpans,
  type Span,
  textLine,
} from './lines.ts';
import { matchReference, scanReferences } from './references.ts';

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

export function formatMarkdown(lines: readonly Line[]): string {
  const output: string[] = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i] as Line;
    if (line.kind !== 'code') {
      output.push(prefix(line.indent) + formatLine(line));
      i++;
      continue;
    }
    const block = [line];
    for (let next = lines[++i]; next && belongsTo(line, next); next = lines[++i]) {
      block.push(next as typeof line);
    }
    output.push(...formatCode(line.language, line.indent, block.map(lineText)));
  }
  return output.join('\n');
}

const belongsTo = (block: Line & { kind: 'code' }, line: Line) =>
  line.kind === 'code' && line.language === block.language && line.indent === block.indent;

const prefix = (indent: number) => (indent > 0 ? `${'  '.repeat(indent - 1)}- ` : '');

function formatLine(line: Exclude<Line, { kind: 'code' }>): string {
  // 行頭にあると別の意味になる文字を、ただの文字として残す。
  const text = formatSpans(line.spans).replace(/^[ \t]/, (space) => `&#${space.charCodeAt(0)};`);
  if (line.kind === 'heading') return `${'#'.repeat(line.level)} ${text}`;
  if (line.kind === 'quote') return `> ${text}`;
  if (FENCE.test(text)) return SEPARATOR + text;
  return text.replace(/^(?=(?:[-+*]|#{1,6})(?: |$)|>)/, '\\');
}

function formatCode(language: string, indent: number, texts: string[]): string[] {
  const longest = Math.max(2, ...texts.map((text) => text.match(/^`+/)?.[0].length ?? 0));
  const fence = '`'.repeat(longest + 1);
  const inner = '  '.repeat(indent);
  return [
    `${prefix(indent)}${fence}${language}`,
    ...texts.map((text) => (text ? inner + text : '')),
    inner + fence,
  ];
}

// 画面には出ず、隣り合う記号を切り離すだけの、Markdownの決まり文句。
export const SEPARATOR = '<!-- -->';

function formatSpans(source: readonly Span[]): string {
  const spans = normalizeSpans(source);
  const output = nestSpans(spans, (format) => MARKERS[format], escapeText);
  // `*斜め***太い**` のように記号が続くと、読み手によって切れ目が変わる。
  // 自分で読み直して元に戻らないときだけ、記号を1つずつ区切り、かっこなども打ち消す。
  if (isSame(parseSpans(output), spans)) return output;
  const strict = nestSpans(
    spans,
    (format) => SEPARATOR + MARKERS[format] + SEPARATOR,
    (text) => escapeText(text, /[*`_~[]/g),
  );
  return strict.replaceAll(SEPARATOR + SEPARATOR, SEPARATOR);
}

const isSame = (a: readonly Span[], b: readonly Span[]) => JSON.stringify(a) === JSON.stringify(b);

function nestSpans(
  spans: readonly Span[],
  marker: (format: Wrapping) => string,
  toPlain: (text: string) => string,
): string {
  let output = '';
  let open: Wrapping[] = [];
  for (const [index, span] of spans.entries()) {
    const wanted = span.formats.filter((format) => format !== 'code');
    // 内側から順に閉じ、続くものは開いたままにする。
    const keep = open.findIndex((format) => !wanted.includes(format));
    const closing = keep === -1 ? [] : open.slice(keep);
    output += closing.reverse().map(marker).join('');
    open = keep === -1 ? open : open.slice(0, keep);
    const opening = orderByLifetime(
      wanted.filter((format) => !open.includes(format)),
      spans.slice(index),
    );
    output += opening.map(marker).join('');
    open = [...open, ...opening];
    output += span.formats.includes('code') ? formatInlineCode(span.text) : toPlain(span.text);
  }
  return output + [...open].reverse().map(marker).join('');
}

/** 長く続く書式を外側にする。`**太い*斜め*太い**` のように、途中で閉じ直さずに済む。 */
function orderByLifetime(formats: readonly Wrapping[], rest: readonly Span[]): Wrapping[] {
  const lifetime = (format: Format) => {
    const end = rest.findIndex((span) => !span.formats.includes(format));
    return end === -1 ? rest.length : end;
  };
  return [...formats].sort((a, b) => lifetime(b) - lifetime(a));
}

function formatInlineCode(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = '`'.repeat(longest + 1);
  // 端が ` か空白のときは、間に1つ空白を入れるのがMarkdownの決まり。
  const pad = /^`|`$|^ [\s\S]* $/.test(text) && text.trim() ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** 参照はそのまま、それ以外の部分では、記号に見える文字の前に \ を置く。 */
function escapeText(text: string, symbols = /[*`_]/g): string {
  const guard = (plain: string) =>
    plain
      .replace(/\\(?=[!-/:-@[-`{-~]|$)/g, '\\\\')
      .replace(symbols, '\\$&')
      .replace(/~(?=~)|(?<=~)~/g, '\\~')
      .replace(/&(?=#\d+;)|<(?=!--)/g, '\\$&');
  let output = '';
  let from = 0;
  for (const { start, end } of scanReferences(text)) {
    output += guard(text.slice(from, start)) + text.slice(start, end);
    from = end;
  }
  return output + guard(text.slice(from));
}

// ---- 読み込み ----

export const FENCE = /^(`{3,}|~{3,})\s*([^`]*)$/;

/** 囲んだコードを閉じる行。開いた記号と同じか、それより長い。 */
export const closingFence = (mark: string) => new RegExp(`^\\s*${mark[0]}{${mark.length},}\\s*$`);

/**
 * 少しずつ届く文章のうち、続きに何が来ても読み方が変わらない、行の終わりまでの長さ。
 * 囲んだコードは、閉じるまでをひとまとまりにする。
 */
export function finishedLength(markdown: string): number {
  let finished = 0;
  let close: RegExp | null = null;
  for (let from = 0; ; ) {
    const end = markdown.indexOf('\n', from);
    if (end === -1) return finished;
    const row = markdown.slice(from, end);
    from = end + 1;
    if (close) close = close.test(row) ? null : close;
    else {
      const [, mark] = splitIndent(row).text.match(FENCE) ?? [];
      if (mark) close = closingFence(mark);
    }
    if (!close) finished = from;
  }
}

export function parseMarkdown(markdown: string): Line[] {
  const rows = markdown.replace(/\r\n?/g, '\n').split('\n');
  const lines: Line[] = [];
  for (let i = 0; i < rows.length; i++) {
    const { indent, width, text } = splitIndent(rows[i] as string);
    const fence = text.match(FENCE);
    if (!fence) {
      lines.push(parseLine(text, indent));
      continue;
    }
    const [, mark = '', info = ''] = fence;
    const language = info.trim().split(/\s+/)[0] ?? '';
    const close = closingFence(mark);
    const body: string[] = [];
    while (++i < rows.length && !close.test(rows[i] as string)) {
      body.push(stripIndent(rows[i] as string, width));
    }
    for (const code of body.length ? body : ['']) {
      const spans: Span[] = code ? [{ text: code, formats: [] }] : [];
      lines.push({ kind: 'code', language, indent, spans });
    }
  }
  return lines;
}

/** 行頭の空白と「- 」から、字下げの深さを決める。空白2つかタブ1つで1段。 */
export function splitIndent(row: string): { indent: number; width: number; text: string } {
  const spaces = row.match(/^[ \t]*/)?.[0] ?? '';
  const columns = spaces.replace(/\t/g, '  ').length;
  const rest = row.slice(spaces.length);
  const bullet = rest.match(/^[-*+](?: +|$)/)?.[0];
  if (bullet !== undefined) {
    const indent = Math.floor(columns / 2) + 1;
    return { indent, width: columns + 2, text: rest.slice(bullet.length) };
  }
  // 空白だけの行は、空の行として扱う。
  if (!rest) return { indent: 0, width: 0, text: '' };
  return { indent: Math.ceil(columns / 2), width: columns, text: rest };
}

export function stripIndent(row: string, width: number): string {
  let removed = 0;
  let from = 0;
  while (removed < width && (row[from] === ' ' || row[from] === '\t')) {
    removed += row[from] === '\t' ? 2 : 1;
    from++;
  }
  return row.slice(from);
}

export function parseLine(text: string, indent: number): Line {
  const heading = text.match(/^(#{1,6})(?: +(.*))?$/);
  if (heading) {
    const level = Math.min(3, heading[1]?.length ?? 1) as HeadingLevel;
    return { kind: 'heading', level, indent, spans: parseSpans(heading[2] ?? '') };
  }
  const quote = text.match(/^> *(.*)$/);
  if (quote) return { kind: 'quote', indent, spans: parseSpans(quote[1] ?? '') };
  return text ? { kind: 'text', indent, spans: parseSpans(text) } : textLine('', indent);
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
  const formats = tokens.map(() => new Set<Format>());
  pairMarkers(tokens, formats);
  return joinSpans(
    tokens.map((token, index) => ({
      text: token.marker ? literal(token) : token.text,
      formats: [...(formats[index] ?? []), ...(token.code ? (['code'] as const) : [])],
    })),
  );
}

/** 書式にならなかった記号は、ただの文字に戻す。 */
const literal = ({ marker, left }: Token) => (marker === '~' ? '~~' : (marker ?? '')).repeat(left);

/** 閉じる記号から左へ、対になる開く記号を探す。CommonMarkと同じ手順。 */
function pairMarkers(tokens: Token[], formats: Set<Format>[]): void {
  let openers: number[] = [];
  for (const [index, closer] of tokens.entries()) {
    if (!closer.marker) continue;
    while (closer.canClose && closer.left > 0) {
      const at = openers.findLastIndex((i) => canPair(tokens[i] as Token, closer));
      const from = openers[at];
      const opener = from === undefined ? undefined : tokens[from];
      if (from === undefined || !opener) break;
      const width = opener.left >= 2 && closer.left >= 2 ? 2 : 1;
      const format = closer.marker === '~' ? 'strikethrough' : width === 2 ? 'bold' : 'italic';
      for (let i = from + 1; i < index; i++) formats[i]?.add(format);
      opener.left -= width;
      closer.left -= width;
      openers = openers.slice(0, opener.left > 0 ? at + 1 : at);
    }
    if (closer.canOpen && closer.left > 0) openers.push(index);
  }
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
      const code = readInlineCode(source, i);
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

export function readInlineCode(
  source: string,
  start: number,
): { text: string; end: number } | null {
  const fence = source.slice(start).match(/^`+/)?.[0] ?? '';
  const from = start + fence.length;
  const close = [...source.slice(from).matchAll(/`+/g)].find((m) => m[0].length === fence.length);
  if (!close) return null;
  const inner = source.slice(from, from + close.index);
  const isPadded = /^ [\s\S]* $/.test(inner) && inner.trim() !== '';
  return { text: isPadded ? inner.slice(1, -1) : inner, end: from + close.index + fence.length };
}
