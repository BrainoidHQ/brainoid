import {
  isTypeRelation,
  NO_FACTS,
  NOTE_KINDS,
  type NoteFacts,
  type NoteKind,
  noteKey,
  noteTitleSchema,
  PROPERTIES_MAX,
  PROPERTY_VALUES_MAX,
} from '@brainoid/contract';
import { hasFacts, isShortEnough, toName } from './facts.ts';
import { formatMarkdown } from './markdown.ts';
import { linkedTitles } from './references.ts';

/**
 * 1つのノートを書き出したMarkdownのファイル。種類と欄は、先頭の「---」の間に、
 * Obsidianなどで、そのままプロパティになるYAMLで書く。本文の1行目の見出しがタイトルになる。
 *
 *     ---
 *     type: 本
 *     著者:
 *       - "[[宮沢賢治]]"
 *     ---
 */
export interface NoteFile {
  kind: NoteKind;
  facts: NoteFacts;
  /** 残りの文章。タイトルの見出しも含む。 */
  rest: string;
}

const KIND = 'kind';
const TYPE = 'type';

export function formatNoteFile(note: {
  title: string;
  kind: NoteKind;
  facts: NoteFacts;
  markdown: string;
}): string {
  const { title, kind, facts, markdown } = note;
  const heading = formatMarkdown([
    { kind: 'heading', level: 1, indent: 0, spans: [{ text: title, formats: [] }] },
  ]);
  return `${formatFront(kind, facts)}${heading}\n\n${markdown}\n`;
}

function formatFront(kind: NoteKind, facts: NoteFacts): string {
  if (kind === 'note' && !hasFacts(facts)) return '';
  const lines = facts.properties.flatMap(({ name, values }) =>
    values.length > 1
      ? [`${quote(name)}:`, ...values.map((value) => `  - ${quote(value)}`)]
      : [`${quote(name)}: ${values.map(quote).join('')}`.trimEnd()],
  );
  if (facts.type !== null) lines.unshift(`${TYPE}: ${quote(facts.type)}`);
  // 「kind」という名前のプロパティと取り違えないように、そのときはいつも書く。
  if (kind !== 'note' || facts.properties.some(({ name }) => noteKey(name) === KIND)) {
    lines.unshift(`${KIND}: ${kind}`);
  }
  return `---\n${lines.join('\n')}\n---\n\n`;
}

/** 記号や、ほかの道具がtrueや数と読む言葉でなければ、そのまま書ける。 */
const PLAIN = /^[\p{L}\p{N}](?:[\p{L}\p{N} _./-]*[\p{L}\p{N}_./-])?$/u;
const quote = (text: string) =>
  PLAIN.test(text) && !/^(?:true|false|yes|no|on|off|null)$/i.test(text)
    ? text
    : JSON.stringify(text);

/**
 * 先頭の種類と欄を読み、残りの文章と分ける。
 * ほかの道具が書いたものでも、項目と値だけなら欄にする。それより込み入ったものは、文章として残す。
 */
export function readNoteFile(text: string): NoteFile {
  const nothing: NoteFile = { kind: 'note', facts: NO_FACTS, rest: text };
  const match = text.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)(?:[ \t]*\r?\n)*/);
  const entries = match?.[1] === undefined ? null : readFront(match[1].split(/\r?\n/));
  if (!match || !entries?.length) return nothing;

  let kind: NoteKind | undefined;
  let type: string | null = null;
  const properties: NoteFacts['properties'] = [];
  for (const { name, values } of entries) {
    const known = NOTE_KINDS.find((one) => one === values[0]);
    if (kind === undefined && name === KIND && known) {
      kind = known;
    } else if (isTypeRelation(name)) {
      if (values.length > 1 || type !== null) return nothing;
      type = linkedTitles(values[0] ?? '')[0] ?? values[0] ?? null;
    } else {
      if (toName(name) === null) return nothing;
      properties.push({ name, values });
    }
  }
  const facts = { type, properties };
  return isStorable(facts)
    ? { kind: kind ?? 'note', facts, rest: text.slice(match[0].length) }
    : nothing;
}

/** 欄に収まらない、長い値や多すぎる項目は、切り捨てずに文章として残す。 */
const isStorable = ({ type, properties }: NoteFacts): boolean =>
  (type === null || noteTitleSchema.safeParse(type).success) &&
  properties.length <= PROPERTIES_MAX &&
  properties.every(
    ({ values }) => values.length <= PROPERTY_VALUES_MAX && values.every(isShortEnough),
  );

type Entry = { name: string; values: string[] };

/** 読み取れない行が1つでもあれば、null。 */
function readFront(lines: readonly string[]): Entry[] | null {
  const entries: Entry[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const item = line.match(/^[ \t]*-[ \t]+(.*)$/)?.[1];
    const last = entries.at(-1);
    if (item !== undefined) {
      const value = readScalar(item);
      if (!last || value === null) return null;
      if (value) last.values.push(value);
      continue;
    }
    const [, quoted, plain, rest = ''] =
      line.match(
        /^(?:("(?:[^"\\]|\\.)*")|([^\s"'#[\]{}&*!|>%@`-][^:]*?))[ \t]*:(?:[ \t]+(.*))?$/,
      ) ?? [];
    const name = quoted ? readScalar(quoted) : plain;
    const values = readValues(rest);
    if (!name || !values) return null;
    entries.push({ name, values });
  }
  return entries;
}

function readValues(text: string): string[] | null {
  const list = text.trim().match(/^\[(?!\[)(.*)\]$/)?.[1];
  if (list === undefined) {
    const value = readScalar(text);
    return value === null ? null : value ? [value] : [];
  }
  const values = (list.match(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,\s][^,]*/g) ?? []).map(
    readScalar,
  );
  return values.includes(null)
    ? null
    : (values.filter((value) => value !== null && value !== '') as string[]);
}

/** 1つの値。入れ子や、何行にもわたる書き方は読まない。 */
function readScalar(source: string): string | null {
  const text = source.trim();
  if (text.startsWith('"')) {
    try {
      const value: unknown = JSON.parse(text);
      return typeof value === 'string' ? value : null;
    } catch {
      return null;
    }
  }
  const single = text.match(/^'((?:[^']|'')*)'$/)?.[1];
  if (single !== undefined) return single.replaceAll("''", "'");
  if (text.startsWith('[[')) return text;
  return /^[[\]{}&*!|>%@`'#]|:\s|\s#|:$/.test(text) ? null : text;
}
