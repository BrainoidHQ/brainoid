import type { IncomingMessage } from 'node:http';
import { PROPERTY_URL_MAX } from '@brainoid/contract';
import { imageText } from '@brainoid/document';
import { getPublic, isOpenable, readBytes } from '@brainoid/shared-server';
import { sawUnreadable } from '../guard/signs.ts';

/**
 * 本の表紙や人物の写真のURLを、Webのページから読み取る。
 *
 * 使うのは、ページの持ち主が「紹介するときは、この画像を」と書いた印（og:image）だけ。画像は預からず、URLだけを返す。
 * AIの側で、こちらのサーバーが外部のサイトにつなぐのは、ここだけ。どのURLにつなぐかは、AIや、読んだノートの書き手が
 * 決められるので、社内や手元のサーバーには、つながらないようにする。
 */

export interface Picture {
  url: string;
  /** ページの題。違う本の画像でないかを、AIが確かめる。 */
  title: string;
}
/** 画像がないか、読めなければnull。 */
export type FindPicture = (pageUrl: string, signal: AbortSignal) => Promise<Picture | null>;

const TIME_LIMIT_MS = 10_000;
const REDIRECTS_MAX = 4;
/** 印はページの先頭にあるので、ここまで読めば足りる。 */
const BYTES_MAX = 512 * 1024;
const TITLE_MAX = 200;
const USER_AGENT = 'Mozilla/5.0 (compatible; BrainoidNotes/1.0; link preview)';

export const findPicture: FindPicture = async (pageUrl, signal) => {
  const limited = AbortSignal.any([signal, AbortSignal.timeout(TIME_LIMIT_MS)]);
  try {
    const { response, url } = await open(pageUrl, 'text/html', limited);
    const picture = readPicture(await readText(response), url);
    if (!picture) return null;
    // 消えた画像や、画像でないものを、欄に残さない。
    const image = await open(picture.url, 'image/*', limited);
    image.response.destroy();
    return /^image\//i.test(image.response.headers['content-type'] ?? '') ? picture : null;
  } catch (error) {
    signal.throwIfAborted();
    sawUnreadable(error);
    return null;
  }
};

// ---- 外につなぐ ----

async function open(source: string, accept: string, signal: AbortSignal) {
  let url = new URL(source);
  for (let hop = 0; hop <= REDIRECTS_MAX; hop++) {
    const response = await getPublic(url, { Accept: accept, 'User-Agent': USER_AGENT }, signal);
    const { statusCode = 0, headers } = response;
    if (statusCode === 200) return { response, url };
    response.destroy();
    if (statusCode < 300 || statusCode >= 400 || !headers.location) break;
    url = new URL(headers.location, url);
  }
  throw new Error('ページを開けません');
}

async function readText(response: IncomingMessage): Promise<string> {
  const type = response.headers['content-type'] ?? '';
  if (!/^(?:text\/html|application\/xhtml\+xml)/i.test(type)) {
    response.destroy();
    throw new Error('ページではありません');
  }
  return decode(await readBytes(response, BYTES_MAX), type);
}

/** 日本のサイトには、UTF-8でないものも残っている。 */
export function decode(bytes: Buffer, type: string): string {
  const pattern = /charset\s*=\s*["']?([\w-]+)/i;
  const [, charset = 'utf-8'] =
    type.match(pattern) ?? bytes.subarray(0, 4_096).toString('latin1').match(pattern) ?? [];
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return bytes.toString('utf8');
  }
}

// ---- 印を読む ----

/**
 * どんなページが届くかは、わからない。閉じていない印や長い名前が並んでいても、長さに比例した時間で読み終わるように、
 * 次の < を越えて探さず、名前の長さも限る。
 */
const META = /<meta\s[^<>]*>/gi;
const TITLE = /<title[^<>]*>([^<]*)/i;
const ATTRIBUTE = /(?<![\w:.-])([a-z][\w:.-]{0,30})\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;

const IMAGE_NAMES = ['og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image'];

export function readPicture(html: string, page: URL): Picture | null {
  const marks = new Map<string, string>();
  for (const [tag] of html.matchAll(META)) {
    const attributes = attributesOf(tag);
    const name = (attributes.get('property') ?? attributes.get('name'))?.toLowerCase();
    const content = attributes.get('content')?.trim();
    if (name && content && !marks.has(name)) marks.set(name, content);
  }
  const written = html.match(TITLE)?.[1] ?? '';
  const title = (marks.get('og:title') ?? withoutEntities(written)).replace(/\s+/gu, ' ').trim();
  for (const name of IMAGE_NAMES) {
    const url = imageUrl(marks.get(name), page);
    if (url) return { url, title: title.slice(0, TITLE_MAX) };
  }
  return null;
}

function attributesOf(tag: string): Map<string, string> {
  return new Map(
    [...tag.matchAll(ATTRIBUTE)].map(([, name = '', double, single, bare]) => [
      name.toLowerCase(),
      withoutEntities(double ?? single ?? bare ?? ''),
    ]),
  );
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const withoutEntities = (text: string) =>
  text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (whole, ...found) => {
    const [decimal, hex, name] = found as (string | undefined)[];
    if (name) return ENTITIES[name.toLowerCase()] ?? whole;
    const code = decimal ? Number(decimal) : Number.parseInt(hex ?? '', 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

/** 欄に画像として入れられるURLにする。httpで書かれていても、httpsで開けるかを、あとで確かめる。 */
function imageUrl(source: string | undefined, page: URL): string | null {
  if (!source || !URL.canParse(source, page.href)) return null;
  const url = new URL(source, page);
  if (url.protocol === 'http:') url.protocol = 'https:';
  // ( ) などは、画像の書き方の記号とぶつかる。
  const href = url.href.replace(/[()*~]/g, (letter) => `%${letter.charCodeAt(0).toString(16)}`);
  return isOpenable(url) && href.length < PROPERTY_URL_MAX - 10 && imageText(href) ? href : null;
}
