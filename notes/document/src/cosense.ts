import { imageSource, imageText } from './images.ts';
import { type Format, joinSpans, type Line, rowLine, type Span, textLine } from './lines.ts';
import { iconLink, noteLink } from './references.ts';

/** Cosense（旧Scrapbox）の「Export Pages」で得られるJSON。使う部分だけを書く。 */
export interface CosenseExport {
  name?: string;
  displayName?: string;
  pages: CosensePage[];
}

export interface CosensePage {
  title: string;
  /** 秒単位のUNIX時刻。 */
  created?: number;
  updated?: number;
  /** 1行目はタイトル。「metadataを含む」で書き出すと、行ごとの情報が付く。 */
  lines: (string | { text: string })[];
}

/** Cosense独自の記法を、Brainoid Notesの行に直す。読めない記法は、文字のまま残す。 */
export function convertCosensePage(page: CosensePage): Line[] {
  const rows = page.lines
    .slice(1)
    .map((line) => split(typeof line === 'string' ? line : line.text));
  const lines: Line[] = [];
  for (let i = 0; i < rows.length; ) {
    const row = rows[i] as Row;
    i++;
    const block = row.text.match(/^(code|table):(.+)$/);
    if (!block) {
      const quote = row.text.match(/^> ?(.*)$/);
      lines.push({
        kind: quote ? 'quote' : 'text',
        indent: row.indent,
        spans: convertInline(quote?.[1] ?? row.text),
      });
      continue;
    }
    const body: Row[] = [];
    while (i < rows.length && (rows[i] as Row).indent > row.indent) body.push(rows[i++] as Row);
    const name = block[2]?.trim() ?? '';
    lines.push(...(block[1] === 'code' ? codeBlock(name, row, body) : tableBlock(name, row, body)));
  }
  while (lines.length && isBlank(lines.at(-1) as Line)) lines.pop();
  return lines;
}

interface Row {
  indent: number;
  text: string;
  raw: string;
}

const isBlank = (line: Line) => line.kind === 'text' && line.spans.length === 0;

function split(raw: string): Row {
  const lead = raw.match(/^[ \t\u3000]*/)?.[0] ?? '';
  return { indent: lead.length, text: raw.slice(lead.length), raw };
}

function codeBlock(name: string, row: Row, body: Row[]): Line[] {
  const extension = name.match(/\.([\w+#-]+)$/)?.[1];
  const isLanguage = /^[\w+#-]+$/.test(name);
  const language = extension ?? (isLanguage ? name : '');
  const code = (body.length ? body : [{ raw: '' }]).map(
    ({ raw }): Line => ({
      kind: 'code',
      language,
      indent: row.indent,
      spans: joinSpans([{ text: raw.slice(row.indent + 1), formats: [] }]),
    }),
  );
  // 「code:main.py」のようにファイル名があれば、上の行に残す。
  return isLanguage ? code : [textLine(name, row.indent), ...code];
}

function tableBlock(name: string, row: Row, body: Row[]): Line[] {
  const rows = body.map(({ raw }) =>
    raw
      .slice(row.indent + 1)
      .split('\t')
      .map(convertInline),
  );
  return [textLine(name, row.indent), ...rows.map((cells) => rowLine(cells, [], row.indent))];
}

function convertInline(text: string): Span[] {
  return joinSpans(inline(text, []));
}

/** 角かっこの入れ子を読む深さ。それより深いものは、文字のまま残す。 */
const DEPTH_MAX = 10;

const DECORATIONS: Record<string, Format> = { '*': 'bold', '/': 'italic', '-': 'strikethrough' };

function inline(text: string, formats: readonly Format[], depth = 0): Span[] {
  const spans: Span[] = [];
  const closing = depth < DEPTH_MAX ? closingBrackets(text) : null;
  let plain = '';
  const flush = () => {
    if (plain) spans.push(...withTags(plain, formats));
    plain = '';
  };
  for (let i = 0; i < text.length; ) {
    const char = text[i];
    const close = char === '`' ? text.indexOf('`', i + 1) : -1;
    if (close > i + 1) {
      flush();
      spans.push({ text: text.slice(i + 1, close), formats: [...formats, 'code'] });
      i = close + 1;
      continue;
    }
    const end = closing?.get(i) ?? -1;
    if (end === -1) {
      plain += char;
      i++;
      continue;
    }
    flush();
    spans.push(...bracket(text.slice(i + 1, end), formats, depth + 1));
    i = end + 1;
  }
  flush();
  return spans;
}

/** 開く角かっこごとの、対になる閉じる角かっこの場所。閉じていないものは入らない。 */
function closingBrackets(text: string): Map<number, number> {
  const closing = new Map<number, number>();
  const open: number[] = [];
  for (const { 0: sign, index } of text.matchAll(/[[\]]/g)) {
    if (sign === '[') open.push(index);
    else {
      const start = open.pop();
      if (start !== undefined) closing.set(start, index);
    }
  }
  return closing;
}

function bracket(body: string, formats: readonly Format[], depth: number): Span[] {
  const plain = (text: string): Span[] => [{ text, formats }];

  // Cosenseの [[ ]] は太字。Brainoid Notesのリンクとは意味が違う。
  if (body.startsWith('[') && body.endsWith(']'))
    return inline(body.slice(1, -1), add(formats, 'bold'), depth);

  const decorated = body.match(/^([!"#%&'()*+,\-./{|}<>_~]+) (.+)$/);
  if (decorated) {
    const [, marks = '', content = ''] = decorated;
    const extra = [...marks].flatMap((mark) => DECORATIONS[mark] ?? []);
    return inline(content, extra.reduce(add, formats), depth);
  }

  const formula = body.match(/^\$ (.+)$/);
  if (formula) return plain(`$${formula[1]}$`);

  const icon = body.match(/^(.+)\.icon(?:\*(\d{1,2}))?$/);
  if (icon) return plain(iconLink(icon[1] as string).repeat(Number(icon[2] ?? 1)));

  const [url, label] = readUrl(body.trim());
  if (url) return plain(external(url, label));

  const isTitle = body.trim() && !/[[\]\n]/.test(body) && !/^[NS]\d+(\.\d+)?,[EW]\d/.test(body);
  return plain(isTitle ? noteLink(body.trim()) : `[${body}]`);
}

/** 「URL 名前」か「名前 URL」。どちらでもなければ空。 */
function readUrl(body: string): [url?: string, label?: string | undefined] {
  const [first] = body.match(/^https?:\/\/\S+/) ?? [];
  if (first) {
    const rest = body.slice(first.length);
    return [first, rest.trimStart() || undefined];
  }
  const last = body.match(/\s(https?:\/\/\S+)$/)?.[1];
  const label = last && body.slice(0, -last.length).trimEnd();
  return label ? [last, label] : [];
}

const add = (formats: readonly Format[], format: Format): readonly Format[] =>
  formats.includes(format) ? formats : [...formats, format];

function external(url: string, label: string | undefined): string {
  if (!label && imageSource(url)) return imageText(url) ?? url;
  if (label && /^https?:\/\//.test(label)) return external(label, undefined);
  return label ? `[${label.replace(/[[\]]/g, '')}](${url})` : url;
}

/** #タグ は、同じ名前のノートへのリンクと同じ意味。 */
function withTags(text: string, formats: readonly Format[]): Span[] {
  const converted = text.replace(
    /(^|[\s\u3000])#([^\s\u3000[\]#`]+)/gu,
    (_match, before: string, tag: string) => `${before}${noteLink(tag)}`,
  );
  return [{ text: converted, formats }];
}
