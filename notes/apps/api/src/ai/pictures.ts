import { lookup } from 'node:dns';
import type { IncomingMessage } from 'node:http';
import { get } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { PROPERTY_IMAGE_MAX } from '@brainoid/contract';
import { imageText } from '@brainoid/document';

/**
 * 本の表紙や人物の写真のURLを、Webのページから読み取る。
 *
 * 使うのは、ページの持ち主が「紹介するときは、この画像を」と書いた印（og:image）だけ。画像は預からず、URLだけを返す。
 * AIの側で、こちらのサーバーが外のサイトにつなぐのは、ここだけ。どのURLにつなぐかは、AIや、読んだページの書き手が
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
  } catch {
    signal.throwIfAborted();
    return null;
  }
};

// ---- 外につなぐ ----

const reserved = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const) {
  reserved.addSubnet(address, prefix, 'ipv4');
}
// IPv6で公開されているのは 2000::/3 だけ。その中の、IPv4を包んだものと、例のための番号も除く。
const open6 = new BlockList();
open6.addSubnet('2000::', 3, 'ipv6');
reserved.addSubnet('2001::', 23, 'ipv6');
reserved.addSubnet('2001:db8::', 32, 'ipv6');
reserved.addSubnet('2002::', 16, 'ipv6');
reserved.addSubnet('3fff::', 20, 'ipv6');

/** だれでもつなげる、公開された宛先か。 */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !reserved.check(address, 'ipv4');
  return family === 6 && open6.check(address, 'ipv6') && !reserved.check(address, 'ipv6');
}

/** つなぐ直前に引いた番号を確かめ、その番号につなぐ。確かめたあとで、別の番号に替えられることもない。 */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    const [first] = addresses ?? [];
    if (error) callback(error, '', 4);
    else if (!first || !addresses.every(({ address }) => isPublicAddress(address))) {
      callback(new Error('公開された宛先ではありません'), '', 4);
    } else if (options.all) callback(null, addresses);
    else callback(null, first.address, first.family);
  });
};

/** httpsの、ふつうのURLか。番号を直に書いたものは、名前を引かないので、確かめずに断る。 */
export function isOpenable(url: URL): boolean {
  const { protocol, port, username, password, hostname } = url;
  const isAddress = isIP(hostname.replace(/^\[|\]$/g, '')) !== 0;
  return protocol === 'https:' && !port && !username && !password && !isAddress;
}

async function open(source: string, accept: string, signal: AbortSignal) {
  let url = new URL(source);
  for (let hop = 0; hop <= REDIRECTS_MAX; hop++) {
    const response = await request(url, accept, signal);
    const { statusCode = 0, headers } = response;
    if (statusCode === 200) return { response, url };
    response.destroy();
    if (statusCode < 300 || statusCode >= 400 || !headers.location) break;
    url = new URL(headers.location, url);
  }
  throw new Error('ページを開けません');
}

function request(url: URL, accept: string, signal: AbortSignal): Promise<IncomingMessage> {
  if (!isOpenable(url)) throw new Error('開けないURLです');
  const headers = { Accept: accept, 'Accept-Encoding': 'identity', 'User-Agent': USER_AGENT };
  return new Promise((resolve, reject) => {
    get(url, { headers, signal, agent: false, lookup: publicLookup }, resolve).on('error', reject);
  });
}

async function readText(response: IncomingMessage): Promise<string> {
  const type = response.headers['content-type'] ?? '';
  if (!/^(?:text\/html|application\/xhtml\+xml)/i.test(type)) {
    response.destroy();
    throw new Error('ページではありません');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= BYTES_MAX) break;
  }
  return decode(Buffer.concat(chunks).subarray(0, BYTES_MAX), type);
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
  return isOpenable(url) && href.length < PROPERTY_IMAGE_MAX - 10 && imageText(href) ? href : null;
}
