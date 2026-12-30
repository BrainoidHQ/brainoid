import {
  FORMATS,
  fillRow,
  type Line,
  type RowLine,
  type Span,
  TABLE_CELLS_MAX,
  textLine,
} from './lines.ts';
import {
  codeReader,
  markerToken,
  parseLine,
  parseRow,
  parseSpans,
  readLanguage,
  readStart,
  SEPARATOR,
} from './markdown.ts';
import {
  closingFence,
  FENCE,
  isBlankRow,
  isDividerRow,
  isTableBody,
  mayStartTable,
  Nesting,
  readTableHead,
  splitIndent,
  stripIndent,
  type TableHead,
} from './markdown-rows.ts';
import { matchReference } from './references.ts';

/** 新しい行を始めるか、いまの行の続きに文字を足す。書いたものを直したり消したりはしない。 */
export type StreamStep = { type: 'line'; line: Line } | { type: 'text'; spans: Span[] };

/**
 * 少しずつ届くMarkdownを、「足すだけ」の書き込みに変える。
 *
 * 書いている途中の行には、ほかの人も書き込める。あとから書き直すと、その文字を巻き込むので、
 * `**太字` のように続きで読み方が変わる部分は、決まるまで待ってから出す。
 */
export class MarkdownStream {
  private row = '';
  /** いまの行に、もう出した文字。まだ行を始めていなければnull。 */
  private shown: Span[] | null = null;
  private code: { indent: number; width: number; language: string; close: RegExp } | null = null;
  /** 表の見出しに見える行。次の行が届くまで、表なのか、ただの文字なのかが決まらない。 */
  private header: string | null = null;
  private table: (TableHead & { indent: number }) | null = null;
  private last: Line['kind'] | null = null;
  /** 表に、これまでに書いたセルの数。 */
  private cells = 0;
  private readonly nesting = new Nesting();

  push(chunk: string): StreamStep[] {
    const steps: StreamStep[] = [];
    this.row += chunk.replace(/\r/g, '');
    for (let end = this.row.indexOf('\n'); end !== -1; end = this.row.indexOf('\n')) {
      const row = this.row.slice(0, end);
      this.row = this.row.slice(end + 1);
      steps.push(...this.finish(row));
    }
    steps.push(...this.preview());
    return steps;
  }

  /** もう続きは来ない。待っていた分をすべて出す。 */
  end(): StreamStep[] {
    const row = this.row;
    this.row = '';
    return [...this.finish(row), ...this.releaseHeader()];
  }

  private finish(row: string): StreamStep[] {
    if (this.code) return this.finishCode(row, this.code);
    if (this.header !== null) {
      const table = readTableHead(this.header, row);
      if (!table) return [...this.releaseHeader(), ...this.finish(row)];
      const indent = this.nesting.levelOf(splitIndent(this.header));
      const header = parseRow(this.header, table, indent);
      this.nesting.enter(indent);
      this.header = null;
      this.table = { ...table, indent };
      // 前の表と、1つにつながらないようにする。
      return this.last === 'row'
        ? [...this.start(textLine('')), ...this.start(header)]
        : this.start(header);
    }
    if (this.table && isTableBody(row, this.table)) {
      const { aligns, indent } = this.table;
      return this.start(this.fill(parseRow(row, this.table, indent), aligns.length));
    }
    this.table = null;
    // 返事の中の空の行は、行が並ぶこの本文では、すき間が空くだけになる。
    if (isBlankRow(row)) return [];
    if (!this.shown && isEdged(row) && mayStartTable(row)) {
      this.header = row;
      return [];
    }
    const split = splitIndent(row);
    const [, mark, info = ''] = (!isDividerRow(row) && split.text.match(FENCE)) || [];
    if (mark) {
      const indent = this.nesting.levelOf(split);
      this.nesting.enter(indent, split.marker?.width);
      const width = split.columns + (split.marker?.width ?? 0);
      this.code = { indent, width, close: closingFence(mark), language: readLanguage(info) };
      return [];
    }
    return this.finishLine(row);
  }

  /** 見出しより短い行には、空のセルを足す。あとからはそろえられないので、1行ずつ見て決める。 */
  private fill(row: RowLine, width: number): RowLine {
    const isSmall = this.cells + width <= TABLE_CELLS_MAX;
    const filled = isSmall ? fillRow(row, width) : row;
    this.cells += filled.aligns.length;
    return filled;
  }

  private finishCode(row: string, code: NonNullable<typeof this.code>): StreamStep[] {
    if (code.close.test(row)) {
      this.code = null;
      return [];
    }
    const { indent, width, language } = code;
    const text = stripIndent(row, width);
    return this.start({ ...textLine(text, indent), kind: 'code', language });
  }

  private finishLine(row: string): StreamStep[] {
    const { shown } = this;
    this.shown = null;
    const line = parseLine(row, this.nesting);
    return shown ? textStep(restOf(line.spans, shown)) : this.start(line);
  }

  /** 表の始まりではなかった行を、ただの文字として出す。 */
  private releaseHeader(): StreamStep[] {
    const { header } = this;
    this.header = null;
    return header === null ? [] : this.finishLine(header);
  }

  private start(line: Line): StreamStep[] {
    this.last = line.kind;
    return [{ type: 'line', line }];
  }

  /** 行の途中でも、もう変わらない部分は先に見せる。 */
  private preview(): StreamStep[] {
    if (this.code || this.header !== null || isUndecided(this.row)) return [];
    const { line, body } = readStart(this.row, this.nesting);
    const spans = parseSpans(body.slice(0, settledLength(body)));
    if (!this.shown) {
      if (!spans.length) return [];
      this.shown = spans;
      return this.start({ ...line, spans });
    }
    if (!isContinued(this.shown, spans)) return [];
    const added = restOf(spans, this.shown);
    this.shown = spans;
    return textStep(added);
  }
}

/** 表は、行の端に | を書いたものだけを見分ける。それ以外は、途中まで見せてしまっている。 */
const isEdged = (row: string) => /^\s*\|/.test(row);

const textStep = (spans: Span[]): StreamStep[] => (spans.length ? [{ type: 'text', spans }] : []);

/** 行頭の記号だけが届いていて、まだ何の行か決まらない。 */
const isUndecided = (row: string) =>
  isEdged(row) ||
  /^\s*(?:(?:[-*_] *)+|\d{1,9}[.)]?)$/.test(row) ||
  /^\s*(?:(?:[-*+]|\d{1,9}[.)]) +)?(?:[-*+#`~\\]*|\[[ xX]?\]? *|> *|#{1,6} +|(?:`{3}|~{3}).*)$/.test(
    row,
  );

/**
 * 続きに何が来ても、読み方が変わらない部分の長さ。
 * 迷うときは短く答える。待っていた分は、行が終わったときに必ず出る。
 */
export function settledLength(source: string): number {
  const open: { marker: string; length: number; at: number }[] = [];
  const readCode = codeReader(source);
  let at = 0;
  while (at < source.length) {
    const rest = source.slice(at);
    if (UNFINISHED.some((pattern) => pattern.test(rest))) break;
    if (rest[0] === '\\') {
      at += 2;
      continue;
    }
    if (rest[0] === '`') {
      const code = readCode(at);
      if (!code || code.end === source.length) break;
      at = code.end;
      continue;
    }
    const reference = matchReference(source, at);
    if (reference) {
      at = reference.end;
      continue;
    }
    const run = rest.match(/^(?:\*+|_+|~~)/)?.[0];
    if (!run) {
      at++;
      continue;
    }
    if (run.length === rest.length) break;
    const { canOpen, canClose, length } = markerToken(source, at, run);
    const last = open.at(-1);
    if (canClose && last && last.marker === run[0] && last.length === length) open.pop();
    else if (canOpen) open.push({ marker: run[0] as string, length, at });
    at += run.length;
  }
  return Math.min(at, open[0]?.at ?? at);
}

/** 残り全部がこの形なら、まだ途中かもしれない。 */
const UNFINISHED = [
  /^\\$/,
  /^~$/,
  /^!$/,
  /^!?\[[^\]\n]{0,400}$/,
  /^\[\[[^[\]\n]{0,400}\]$/,
  /^!?\[[^[\]\n]*\](?:\([^)\s[\]]*)?$/,
  /^h(?:t(?:t(?:ps?(?::\/?)?)?)?)?$/,
  /^https?:\/\/[!-~]*$/,
  /^[@＠](?:[\p{L}\p{M}\p{N}_-]*|\[\[?[^[\]\n]{0,400}\]?)$/u,
  /^&(?:#\d{0,6})?$/,
  // 2つに分かれて届いた絵文字の、前半。
  /^[\uD800-\uDBFF]$/,
  { test: (rest: string) => rest.length < SEPARATOR.length && SEPARATOR.startsWith(rest) },
];

const lengthOf = (spans: readonly Span[]) => spans.reduce((sum, span) => sum + span.text.length, 0);

/** spansの先頭が、もう出した文字と書式まで同じか。 */
function isContinued(shown: readonly Span[], spans: readonly Span[]): boolean {
  const flat = (list: readonly Span[]) =>
    list.flatMap((span) => [...span.text].map((text) => text + span.formats.join()));
  const now = flat(spans);
  return flat(shown).every((character, index) => character === now[index]);
}

/** もう出した文字の続き。 */
function restOf(spans: readonly Span[], shown: readonly Span[]): Span[] {
  let skip = lengthOf(shown);
  const rest: Span[] = [];
  for (const span of spans) {
    const text = span.text.slice(skip);
    skip = Math.max(0, skip - span.text.length);
    if (text)
      rest.push({ text, formats: FORMATS.filter((format) => span.formats.includes(format)) });
  }
  return rest;
}
