import {
  isTypeRelation,
  NO_FACTS,
  NOTE_KIND_NAMES,
  NOTE_KINDS,
  type NoteFacts,
  type NoteKind,
  noteKey,
  noteTitleSchema,
  PROPERTIES_MAX,
  PROPERTY_VALUES_MAX,
} from '@brainoid/notes-contract';
import { isShortEnough, toName } from './facts.ts';
import { type FindFile, fileLink, linkFiles, linkStored, unlinkFiles } from './file-links.ts';
import { textLine } from './lines.ts';
import { formatMarkdown } from './markdown.ts';
import { linkedTitles } from './references.ts';
import { trimEndOf } from './trim.ts';

/**
 * 1つのノートを書き出したMarkdownのファイル。形は Open Knowledge Format（OKF）に従う。
 * https://github.com/open-knowledge-format/open-knowledge-format
 *
 *     ---
 *     type: 本
 *     title: 銀河鉄道の夜
 *     x-brainoid-kind: note
 *     著者: "[[宮沢賢治]]"
 *     generated: { by: "human:alice", at: "2026-12-30T07:00:00.000Z" }
 *     ---
 *
 *     本文
 *
 *     # プロパティ
 *
 *     - 著者: [宮沢賢治](宮沢賢治.md)
 *
 * - typeは、OKFでただ1つの、なければならない項目。型のないノートでは、種類の名前を入れる
 * - プロパティは、Obsidianなどでも読めるように、そのままの名前で書く。OKFが意味を決めた名前と、
 *   このアプリだけの項目には、OKFの勧めるとおり「x-brainoid-」を付ける
 * - OKFがリンクと読むのは、本文の `[文字](ファイル)` だけ。プロパティのつながりが失われないように、
 *   リンクのあるプロパティは、本文の後ろにも並べる
 */
export const OKF_VERSION = '0.3';

export interface NoteFile {
  /** ほかの道具が書いたファイルでは、読み取らない。 */
  title: string | null;
  kind: NoteKind;
  facts: NoteFacts;
  /** 残りの文章。 */
  rest: string;
}

/** 今の内容を書いたのがだれか。 */
export type Writer =
  { kind: 'human'; username: string } | { kind: 'ai'; model: string } | { kind: 'import' };

const OWN = 'x-brainoid-';
const OWN_KIND = `${OWN}kind`;
/** 型の名前が、型のないノートに入れる言葉と同じときに、見分けるために書く。 */
const OWN_TYPE = `${OWN}type`;
/** 前の版が書き出したファイルで、種類を表していた項目。 */
const OLD_KIND = 'kind';
const TYPE = 'type';
const TITLE = 'title';
const DESCRIPTION = 'description';
const TAGS = 'tags';

/** OKF 0.3が意味を決めている名前。 */
const DEFINED = [
  ...[TYPE, TITLE, DESCRIPTION, 'resource', TAGS, 'timestamp'],
  ...['sources', 'usage_window', 'generated', 'verified'],
  ...['status', 'superseded_by', 'stale_after'],
  ...['runtime', 'parameters', 'computation', 'executor', 'attester'],
];

/** OKFのtype。型がなければ、種類の名前。 */
export const conceptType = (kind: NoteKind, { type }: NoteFacts) => type ?? NOTE_KIND_NAMES[kind];

export function formatNoteFile(
  note: {
    title: string;
    kind: NoteKind;
    facts: NoteFacts;
    markdown: string;
    /** エージェントが作り、まだ人が確かめていない。 */
    isProvisional: boolean;
    /** わからなければnull。 */
    writer: Writer | null;
    updatedAt: Date;
  },
  find: FindFile,
  /** 入れた画像を、どのファイルとして一緒に書き出すか。書き出さないものはnull。 */
  findStored: (id: string) => string | null = () => null,
): string {
  const stored = (text: string) => linkStored(text, findStored);
  const { type, properties } = note.facts;
  const facts = {
    type,
    properties: properties.map(({ name, values }) => ({ name, values: values.map(stored) })),
  };
  const parts = [note.markdown, linksIn(facts)].filter(Boolean).join('\n\n');
  const front = frontOf({ ...note, facts }).join('\n');
  return `---\n${front}\n---\n\n${stored(linkFiles(parts, find))}\n`;
}

function frontOf({
  title,
  kind,
  facts,
  isProvisional,
  writer,
  updatedAt,
}: Parameters<typeof formatNoteFile>[0]): string[] {
  const isLikeUntyped = facts.type === NOTE_KIND_NAMES[kind];
  return [
    `${TYPE}: ${quoteText(conceptType(kind, facts))}`,
    `${TITLE}: ${quoteText(title)}`,
    `${OWN_KIND}: ${kind}`,
    ...(isLikeUntyped ? [`${OWN_TYPE}: ${quoteText(facts.type ?? '')}`] : []),
    ...facts.properties.flatMap(({ name, values }) => {
      const key = keyOf(name, values);
      const isText = key === TAGS || key === DESCRIPTION;
      const texts = values.map(isText ? quoteText : quote);
      return values.length > 1 || (key === TAGS && values.length)
        ? [`${quote(key)}:`, ...texts.map((text) => `  - ${text}`)]
        : [`${quote(key)}: ${texts.join('')}`.trimEnd()];
    }),
    ...(isProvisional ? ['status: draft'] : []),
    ...(writer
      ? [`generated: { by: ${JSON.stringify(actorOf(writer))}, at: "${updatedAt.toISOString()}" }`]
      : []),
  ];
}

/** プロパティを書く項目の名前。tagsとdescriptionは、形が合えば、OKFの項目としても読めるように書く。 */
function keyOf(name: string, values: readonly string[]): string {
  if (name === TAGS || (name === DESCRIPTION && values.length <= 1)) return name;
  const key = noteKey(name);
  return DEFINED.includes(key) || key.startsWith(OWN) ? OWN + name : name;
}

/** OKFの決めた、書いた人の表し方。人が書いたものには、必ず「human:」を付ける。 */
function actorOf(writer: Writer): string {
  switch (writer.kind) {
    case 'human':
      return `human:${writer.username}`;
    case 'ai':
      return `brainoid-notes/${writer.model}`;
    case 'import':
      return 'process:brainoid-notes-import';
  }
}

/** ノートへのリンクのあるプロパティを、文章にしたもの。なければ空。 */
function linksIn({ properties }: NoteFacts): string {
  const linked = properties.filter(({ values }) => values.some((one) => linkedTitles(one).length));
  if (!linked.length) return '';
  const lines = linked.map(({ name, values }) => textLine(`${name}: ${values.join('、')}`, 1));
  return `${titleLine('プロパティ')}\n\n${formatMarkdown(lines)}`;
}

export interface IndexEntry {
  type: string;
  title: string;
  file: string;
  /** 一言の説明。なければ空。 */
  description: string;
}

/** プロジェクトのすべてのノートの一覧。OKFの決めた名前（index.md）で置き、書き出したものの入口になる。 */
export function formatIndexFile(
  title: string,
  entries: readonly IndexEntry[],
  find: FindFile,
): string {
  const front = `---\nokf_version: "${OKF_VERSION}"\ntitle: ${quoteText(title)}\n---`;
  const sections = [...Map.groupBy(entries, ({ type }) => type)].map(([type, group]) => {
    const lines = group.map((entry) => {
      const description = linkFiles(formatMarkdown([textLine(entry.description)]), find);
      return `- ${fileLink(entry)}${description && ` - ${description}`}`;
    });
    return `${titleLine(type)}\n\n${lines.join('\n')}`;
  });
  return `${[front, ...sections].join('\n\n')}\n`;
}

const titleLine = (text: string) =>
  formatMarkdown([{ kind: 'heading', level: 1, indent: 0, spans: [{ text, formats: [] }] }]);

/** formatIndexFileが作ったものか。取り込むときに、ノートと取り違えないように見分ける。 */
export const isIndexFile = (text: string) => /^---\r?\n(?:(?!---).*\r?\n)*okf_version:/.test(text);

/** 記号や、ほかの道具がtrueや数と読む言葉でなければ、そのまま書ける。 */
const PLAIN = /^[\p{L}\p{N}](?:[\p{L}\p{N} _./-]*[\p{L}\p{N}_./-])?$/u;
const quote = (text: string) =>
  PLAIN.test(text) && !/^(?:true|false|yes|no|on|off|null)$/i.test(text)
    ? text
    : JSON.stringify(text);
/** 「2024」や「2024-05-01」というタイトルを、数や日付と読まれないようにする。 */
const quoteText = (text: string) => (/^\p{N}/u.test(text) ? JSON.stringify(text) : quote(text));

/**
 * 先頭の種類と欄を読み、残りの文章と分ける。
 * ほかの道具が書いたものでも、項目と値だけなら欄にする。それより込み入ったものは、文章として残す。
 */
export function readNoteFile(text: string): NoteFile {
  const nothing: NoteFile = { title: null, kind: 'note', facts: NO_FACTS, rest: text };
  const match = text.match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  const front = match?.[1] ?? '';
  const isOwn = front.split(/\r?\n/).some((row) => row.startsWith(`${OWN_KIND}:`));
  const entries = readFront((isOwn ? front.replace(PROVENANCE, '') : front).split(/\r?\n/));
  if (!match || !entries?.length) return nothing;
  const body = text.slice(match[0].length);
  const file = isOwn ? readOwn(entries, body) : readOther(entries, body);
  return file && isStorable(file.facts) ? file : nothing;
}

/** だれがいつ書き、確かめたか。取り込むと、取り込んだ人のノートになるので、読まない。 */
const PROVENANCE =
  /^(?:generated|verified|sources|usage_window):.*(?:\r?\n(?:[ \t]|-[ \t]).*)*(?:\r?\n|$)/gm;

/** formatNoteFileが書いたファイル。 */
function readOwn(entries: readonly Entry[], body: string): NoteFile | null {
  const take = (key: string) => entries.find(({ name }) => name === key)?.values[0] ?? null;
  const kind = toKind(take(OWN_KIND)) ?? 'note';
  const type = take(TYPE);
  const properties = entries
    .filter(({ name }) => ![TYPE, TITLE, OWN_KIND, OWN_TYPE, 'status'].includes(name))
    .map(({ name, values }) => ({
      name: name.startsWith(OWN) ? name.slice(OWN.length) : name,
      values,
    }));
  if (properties.some(({ name }) => toName(name) === null)) return null;
  const facts = {
    type: take(OWN_TYPE) ?? (type === NOTE_KIND_NAMES[kind] ? null : type),
    properties,
  };
  // 欄から作った文章は、欄に戻るので、本文には残さない。人が書き換えていたら、そのまま残す。
  const rest = unlinkFiles(body.replace(/\r\n?/g, '\n').replace(/^\n|\n$/g, ''));
  const links = linksIn(facts);
  const isAdded = links !== '' && (rest === links || rest.endsWith(`\n\n${links}`));
  return {
    title: take(TITLE),
    kind,
    facts,
    rest: isAdded ? rest.slice(0, -links.length).replace(/\n\n$/, '') : rest,
  };
}

/** ほかの道具か、このアプリの前の版が書いたファイル。 */
function readOther(entries: readonly Entry[], body: string): NoteFile | null {
  let kind: NoteKind | null = null;
  let type: string | null = null;
  const properties: NoteFacts['properties'] = [];
  for (const { name, values } of entries) {
    const known = toKind(values[0] ?? null);
    if (kind === null && name === OLD_KIND && known) {
      kind = known;
    } else if (isTypeRelation(name)) {
      if (values.length > 1 || type !== null) return null;
      type = linkedTitles(values[0] ?? '')[0] ?? values[0] ?? null;
    } else {
      if (toName(name) === null) return null;
      properties.push({ name, values });
    }
  }
  const rest = body.replace(/^(?:[ \t]*\r?\n)+/, '');
  return { title: null, kind: kind ?? 'note', facts: { type, properties }, rest };
}

const toKind = (value: string | null) => NOTE_KINDS.find((one) => one === value) ?? null;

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
    const item = line.match(/^[ \t]*-[ \t](.*)$/)?.[1];
    const last = entries.at(-1);
    if (item !== undefined) {
      const value = readScalar(item);
      if (!last || value === null) return null;
      if (value) last.values.push(value);
      continue;
    }
    const [, quoted, plain, rest = ''] =
      line.match(/^(?:("(?:[^"\\]|\\.)*")[ \t]*|([^\s"'#[\]{}&*!|>%@`-][^:]*)):(?:[ \t](.*))?$/) ??
      [];
    const name = quoted ? readScalar(quoted) : plain && trimEndOf(plain, ' \t');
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
