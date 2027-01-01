import { createHash, randomBytes } from 'node:crypto';

/** リンクやcookieに入れて渡す、推測できない文字。データベースには、元に戻せない形だけを残す。 */

export const createToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
