import { isIPv4, isIPv6 } from 'node:net';

/**
 * どこから来たか。ログインする前の相手を数えるために使い、どこにも残さない。わからなければnull。
 *
 * ヘッダーは、手前の装置が書くものだけを信じる。相手も同じ名前のヘッダーを送れるが、
 * 手前の装置が書いた分は、いつもいちばん後ろに来る。
 */
export function visitorFrom(
  header: string | undefined,
  address: string | undefined,
): string | null {
  const ip = (header?.split(',').at(-1) ?? address ?? '').trim();
  const mapped = ip.replace(/^::ffff:(?=\d+\.)/i, '');
  if (isIPv4(mapped)) return mapped;
  return isIPv6(ip) ? networkOf(ip) : null;
}

/** IPv6では、1つの回線に、前半の64ビットが同じアドレスがいくつでも付く。前半だけで見分ける。 */
function networkOf(ip: string): string {
  const [head = '', tail] = (ip.split('%')[0] ?? '').split('::');
  const before = head ? head.split(':') : [];
  const after = tail ? tail.split(':') : [];
  const missing = tail === undefined ? 0 : 8 - before.length - after.length;
  const groups = [...before, ...Array<string>(Math.max(0, missing)).fill('0'), ...after];
  return groups
    .slice(0, 4)
    .map((group) => Number.parseInt(group, 16).toString(16))
    .join(':');
}
