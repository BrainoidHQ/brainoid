import { lookup } from 'node:dns';
import type { IncomingMessage } from 'node:http';
import { get } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/**
 * 外部の人が決めたURLを、こちらのサーバーから開く。どこにつなぐかを、ノートの書き手や、外部のアプリが決められるので、
 * 社内や手元のサーバーには、つながらないようにする。転送（リダイレクト）には付いていかない。
 */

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

/** 社内や手元のサーバーを読ませようとしていた。攻撃のことがあるので、呼んだ側で見分けられるようにする。 */
export class InnerAddressError extends Error {
  constructor() {
    super('公開された宛先ではありません');
  }
}

/** つなぐ直前に引いた番号を確かめ、その番号につなぐ。確かめたあとで、別の番号に替えられることもない。 */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    const [first] = addresses ?? [];
    if (error) callback(error, '', 4);
    else if (!first || !addresses.every(({ address }) => isPublicAddress(address))) {
      callback(new InnerAddressError(), '', 4);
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

export function getPublic(
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    if (!isOpenable(url)) throw new Error('開けないURLです');
    get(
      url,
      {
        headers: { ...headers, 'Accept-Encoding': 'identity' },
        signal,
        agent: false,
        lookup: publicLookup,
      },
      resolve,
    ).on('error', reject);
  });
}

/** 中身を、この大きさまで読む。残りは捨てる。 */
export async function readBytes(response: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= limit) break;
  }
  return Buffer.concat(chunks).subarray(0, limit);
}
