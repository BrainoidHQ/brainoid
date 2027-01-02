import { MEMO_MAX, NOTE_TITLE_MAX } from '@brainoid/notes-contract';
import { trimEndOf } from './trim.ts';

/**
 * Webのページを、「Web記事」のノートとして保存するときの、URLとタイトルの読み方。
 * 共有ボタンから届くものは、アプリによって、入っている欄も、付いている印も違う。
 */

/** どこから来たかを数えるための印。外しても、同じページが開く。 */
const MARKS =
  /^(?:utm_\w+|fbclid|gclid|gbraid|wbraid|dclid|msclkid|yclid|twclid|ttclid|igshid|igsh|mc_cid|mc_eid|si)$/i;
/** ほかのサイトでは、検索の言葉などに使う名前なので、このサイトでだけ外す。 */
const X_MARKS = /^(?:s|t|ref_src|ref_url)$/;
const X_HOST = /^(?:www\.|mobile\.)?(?:x|twitter)\.com$/;

/** 空白と、日本語の文の区切りまで。 */
const IN_TEXT = /https?:\/\/[^\s<>"「」『』（）【】、。，]+/iu;
/** 本文に書いたときに、1つのリンクとして読めなくなる文字。 */
const UNLINKABLE = /[^\w\-.:/?#@!$&'+,;=%~]|~(?=~)/gu;

/** 文字の中の、最初のURL。前後に文が続いていてもよい。Webのページを指していなければnull。 */
export function readPageUrl(text: string): string | null {
  const url = URL.parse(findUrl(text));
  if (!url) return null;
  // ノートは、ほかの人も読む。
  url.username = '';
  url.password = '';
  const isX = X_HOST.test(url.hostname);
  const isMark = (name = '') => MARKS.test(name) || (isX && X_MARKS.test(name));
  // 残すものの書き方は、変えない。
  const rest = url.search
    .slice(1)
    .split('&')
    .filter((pair) => !isMark(pair.split('=', 1)[0]));
  url.search = rest.join('&');
  // 「:~:」の後ろは、ページの中で選んだ文を指す印。
  url.hash = url.hash.slice(1).split(':~:', 1)[0] ?? '';
  return url.href.replace(UNLINKABLE, percent);
}

/** 例：example.com */
export const siteOf = (url: string): string => (URL.parse(url)?.host ?? '').replace(/^www\./, '');

/** 同じサイトの、パソコンとスマホのURLの、どちらにも入っている部分。 */
export const sharedHost = (url: string): string =>
  (URL.parse(url)?.host ?? '').replace(/^(?:www|m|mobile)\./, '');

/** 同じページかを比べるための形。 */
export function pageKey(text: string): string {
  const href = readPageUrl(text);
  const url = href && URL.parse(href);
  if (!url) return text;
  // 「#」の後ろは、ページの中の場所。画面の切り替えに使うサイトの分だけを残す。
  const place = /^#[!/]/.test(url.hash) ? url.hash : '';
  return decoded(sharedHost(href) + trimEndOf(url.pathname, '/') + url.search + place);
}

/** ページの題名を、ノートのタイトルに使える文字と長さにする。空のときなどは、noteTitleSchemaで断る。 */
export function toPageTitle(text: string, suffix = ''): string {
  const title = text
    .replace(/\[/g, '（')
    .replace(/\]/g, '）')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^\//, '／');
  const max = NOTE_TITLE_MAX - suffix.length;
  // 絵文字などの途中で切らない。
  const short = () => `${title.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '')}…`;
  return (title.length > max ? short() : title) + suffix;
}

export interface SharedPage {
  /** 見つからなければ空。 */
  url: string;
  title: string;
  memo: string;
}

/** 共有ボタンから届いた文字を、保存画面の欄に分ける。URLが、本文や題名の欄に入って届くこともある。 */
export function readShared({ url, title, text }: Record<'url' | 'title' | 'text', string>) {
  const found = [url, text, title].find((one) => readPageUrl(one)) ?? '';
  const page: SharedPage = {
    url: readPageUrl(found) ?? '',
    title: toPageTitle(withoutUrl(title)),
    memo: withoutUrl(text),
  };
  // 題名がないときに、代わりにURLやサイトの名前を入れてくるアプリもある。
  if (page.title === siteOf(page.url) || page.url.endsWith(`//${page.title}`)) page.title = '';
  if (!page.title) {
    const [first = '', ...rest] = page.memo.split('\n');
    page.title = toPageTitle(first);
    page.memo = rest.join('\n').trim();
  }
  if (toPageTitle(page.memo) === page.title) page.memo = '';
  page.memo = page.memo.slice(0, MEMO_MAX);
  return page;
}

function findUrl(text: string): string {
  const found = trimEndOf(text.match(IN_TEXT)?.[0] ?? '', ".,;:!?'");
  // 「(https://example.com/)」の、閉じるかっこ。
  return found.includes('(') ? found : trimEndOf(found, ')');
}

const withoutUrl = (text: string) => text.replace(findUrl(text), '').trim();

const percent = (letter: string) =>
  Array.from(
    new TextEncoder().encode(letter),
    (byte) => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`,
  ).join('');

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
