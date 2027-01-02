import { errors } from 'jose';

/** 公開鍵を取りに行けなかったか。通行証がおかしいのとは違い、少し待てば直る。 */
export function isKeyFetchFailure(error: unknown): boolean {
  if (!(error instanceof errors.JOSEError)) return true;
  return error instanceof errors.JWKSTimeout || error.code === 'ERR_JOSE_GENERIC';
}
