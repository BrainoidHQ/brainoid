import { ICON_SUFFIX, NOTE_TITLE_MAX, noteKey } from '@brainoid/notes-contract';
import { trimEndOf } from './trim.ts';

/**
 * 本文の中の参照（ノート、メンション、アイコン、URL、画像）。
 *
 * 参照は「Markdownの文字そのもの」として本文に入っていて、ここで読み取る。
 * 文字を直せば行き先が変わり、書き出せばそのままMarkdownになる。
 */
export type ReferenceTarget =
  /** isMentionなら `@[[エージェント]]`。ノートへのリンクでもあるので、改名にも付いていく。 */
  | { kind: 'note'; title: string; isMention: boolean }
  /** `@AI` か `@ユーザー名`。いない人の名前かもしれないので、色を付けるかは画面で決める。 */
  | { kind: 'mention'; name: string }
  | { kind: 'icon'; name: string }
  | { kind: 'url'; url: string }
  | { kind: 'image'; url: string; alt: string };

export interface ReferencePart {
  start: number;
  end: number;
  /** カーソルが外にあるとき、画面から隠す記号の部分。 */
  syntax: boolean;
}

export interface Reference {
  start: number;
  end: number;
  target: ReferenceTarget;
  parts: ReferencePart[];
}

// URLは半角文字だけで区切る。日本語の文にそのまま続けて書いても、つながらない。
// * と ~~ は書式の記号なので含めない。`**https://...**` の閉じる記号を飲み込まないため。
const URL_CHARACTER = String.raw`(?:[\w\-.:/?#@!$&'+,;=%]|~(?!~))`;
const URL_BODY = String.raw`https?://(?:${URL_CHARACTER}|\(${URL_CHARACTER}*\))+`;
// 入れた画像などの、ファイルの場所。ふつうの文の中の「/files/…」と取り違えないように、リンクと画像の行き先でだけ読む。
const FILE_URL = `/files/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}`;
const PLACE = `(?:${URL_BODY}|${FILE_URL})`;

// メールアドレスの途中の @ は、メンションにしない。日本語入力のままの「＠」でもよい。
const AT = String.raw`(?<![\w.+\-])[@＠]`;
// 英数字で始まる名前は、英数字の終わりまで。「@AIこれを直して」と、空白なしで続けても読める。
const MENTIONED = String.raw`[\w\-]+|[\p{L}\p{M}\p{N}_\-]+`;

const SOURCE = [
  String.raw`(?<at>${AT})?\[\[(?<title>[^[\]\n]{1,${NOTE_TITLE_MAX + 100}})\]\]`,
  String.raw`!\[(?<alt>[^[\]\n]*)\]\((?<image>${PLACE})\)`,
  String.raw`\[(?<label>[^[\]\n]+)\]\((?<href>${PLACE})\)`,
  String.raw`(?<!\w)(?<bare>${URL_BODY})`,
  `${AT}(?<name>${MENTIONED})`,
].join('|');
const PATTERN = new RegExp(SOURCE, 'gu');
const STICKY = new RegExp(SOURCE, 'uy');

export function scanReferences(text: string): Reference[] {
  const found: Reference[] = [];
  for (const match of text.matchAll(PATTERN)) {
    const reference = toReference(match);
    if (reference) found.push(reference);
  }
  return found;
}

/** indexの位置から始まる参照。なければnull。 */
export function matchReference(text: string, index: number): Reference | null {
  STICKY.lastIndex = index;
  const match = STICKY.exec(text);
  return match && toReference(match);
}

function toReference(match: RegExpExecArray): Reference | null {
  const { at, title, alt, image, label, href, bare, name } = match.groups ?? {};
  const start = match.index;
  const end = start + match[0].length;
  const hidden = [{ start, end, syntax: true }];

  if (title !== undefined) {
    if (!title.trim()) return null;
    if (title.endsWith(ICON_SUFFIX) && title.length > ICON_SUFFIX.length) {
      const target = { kind: 'icon', name: title.slice(0, -ICON_SUFFIX.length).trim() } as const;
      const from = start + (at?.length ?? 0);
      return { start: from, end, target, parts: [{ start: from, end, syntax: true }] };
    }
    const isMention = at !== undefined;
    const target = { kind: 'note', title: title.replace(/\s+/gu, ' ').trim(), isMention } as const;
    if (!isMention) return { start, end, target, parts: around(start, end, 2, 2) };
    const mark = { start, end: start + 1, syntax: false };
    return { start, end, target, parts: [mark, ...around(start + 1, end, 2, 2)] };
  }
  if (name !== undefined) {
    const parts = [{ start, end, syntax: false }];
    return { start, end, target: { kind: 'mention', name }, parts };
  }
  if (image !== undefined) {
    return { start, end, target: { kind: 'image', url: image, alt: alt ?? '' }, parts: hidden };
  }
  if (label !== undefined && href !== undefined) {
    const target = { kind: 'url', url: href } as const;
    return { start, end, target, parts: around(start, end, 1, href.length + 3) };
  }
  if (bare === undefined) return null;
  const url = trimUrl(bare);
  if (!/^https?:\/\/./.test(url)) return null;
  const stop = start + url.length;
  return {
    start,
    end: stop,
    target: { kind: 'url', url },
    parts: [{ start, end: stop, syntax: false }],
  };
}

/** 文の終わりの句読点は、URLに含めない。 */
const trimUrl = (url: string) => trimEndOf(url, ".,;:!?'");

/** URLだけが書かれた文字か。 */
export function isUrl(text: string): boolean {
  const found = matchReference(text, 0);
  return found?.target.kind === 'url' && found.target.url === text;
}

const FILES = '/files/';
const ONLY_FILE_URL = new RegExp(`^${FILE_URL}$`, 'u');
/** 入れたファイルを指すURLと、そこから読み取る番号。だれが見られるかは、開くときにサーバーが確かめる。 */
export const fileUrl = (id: string) => FILES + id;
export const fileIdOf = (url: string): string | null =>
  ONLY_FILE_URL.test(url) ? url.slice(FILES.length) : null;

const ANY_URL = new RegExp(URL_BODY, 'gu');

/** 文字として書かれた、すべてのURL。コードや [[ ]] の中のように、リンクにならないものも含む。 */
export function scanUrls(text: string): { start: number; end: number; url: string }[] {
  return [...text.matchAll(ANY_URL)].map(({ 0: found, index: start }) => {
    const url = trimUrl(found);
    return { start, end: start + url.length, url };
  });
}

function around(start: number, end: number, before: number, after: number): ReferencePart[] {
  return [
    { start, end: start + before, syntax: true },
    { start: start + before, end: end - after, syntax: false },
    { start: end - after, end, syntax: true },
  ];
}

export const noteLink = (title: string) => `[[${title}]]`;
export const noteMention = (title: string) => `@${noteLink(title)}`;
export const mention = (name: string) => `@${name}`;
export const iconLink = (name: string) => `[[${name}${ICON_SUFFIX}]]`;

export interface Relation {
  name: string;
  /** 名前の範囲。 */
  start: number;
  end: number;
  /** 「::」まで含めた終わり。 */
  stop: number;
}

/** 行頭の「関係名::」。その行のリンクが、どんな関係かを表す。日本語入力のままの「：：」も読む。 */
export function findRelation(text: string): Relation | null {
  const match = text.match(/^(\s*)([^\s:：[\]][^:：[\]\n]{0,40}?)\s*(?:::|：：)(?=\s|\[|$)/u);
  if (!match) return null;
  const [whole, lead = '', name = ''] = match;
  return { name, start: lead.length, end: lead.length + name.length, stop: whole.length };
}

export const readRelation = (text: string): string | null => findRelation(text)?.name ?? null;

/** 関係名として書けるか。改名した先のタイトルに使えない文字があると、書き換えられない。 */
export const isRelationName = (name: string) => findRelation(`${name}::`)?.name === name;

/** 文字の中の、同じプロジェクトのノートへのリンクの行き先。 */
export const linkedTitles = (text: string): string[] =>
  scanReferences(text).flatMap(({ target }) =>
    target.kind === 'note' && !target.title.startsWith('/') ? [target.title] : [],
  );

/** 改名したノートへのリンクを書き換えた文字。 */
export function renameLinks(text: string, oldKey: string, newTitle: string): string {
  let renamed = '';
  let from = 0;
  for (const { start, end, target } of scanReferences(text)) {
    if (target.kind !== 'note' || noteKey(target.title) !== oldKey) continue;
    const link = target.isMention ? noteMention(newTitle) : noteLink(newTitle);
    renamed += text.slice(from, start) + link;
    from = end;
  }
  return renamed + text.slice(from);
}
