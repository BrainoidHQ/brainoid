import { createHash, randomBytes } from 'node:crypto';

/** リンクやcookieに入れて渡す、推測できない文字。データベースには、元に戻せない形だけを残す。 */

export const createToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** 見間違えやすい文字（I、L、O、U）は使わない。32文字なので、どの文字も同じ割合で出る。 */
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** 人が打ち込むこともできるコード。例：7K2M-Q9XD-4RTB-H3WC。当てられないように、16文字（80ビット）にする。 */
export const createCode = () =>
  Array.from(randomBytes(16), (byte, n) => (n && n % 4 === 0 ? '-' : '') + LETTERS[byte % 32]).join(
    '',
  );

/** 打ち込まれたコードを、作ったときの形に揃える。小文字、全角、区切りの違い、見間違いを直す。 */
export function readCode(typed: string): string {
  const letters = typed
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  return letters.match(/.{1,4}/g)?.join('-') ?? '';
}
