import {
  createRemoteJWKSet,
  decodeJwt,
  errors,
  type JWTPayload,
  type JWTVerifyGetKey,
  jwtVerify,
} from 'jose';
import { AppError } from '../http/errors.ts';

/** ログインで確かめられた本人の情報。Brainoid Notesに登録済みとは限らない。 */
export interface Identity {
  uid: string;
  email: string;
  displayName: string;
  photoUrl: string | null;
  /** 最後にログインの操作をした時刻。開いたままの画面が通行証を新しくしても、変わらない。 */
  signedInAt: Date;
}

export type VerifyToken = (token: string) => Promise<Identity>;

const GOOGLE_KEYS =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

export interface VerifierOptions {
  projectId: string;
  emulatorUrl?: string | undefined;
  /** テストで差し替える公開鍵。 */
  keys?: JWTVerifyGetKey;
}

export function createVerifier({ projectId, emulatorUrl, keys }: VerifierOptions): VerifyToken {
  const issuer = `https://securetoken.google.com/${projectId}`;

  if (emulatorUrl) {
    return async (token) => {
      const claims = decodeOrThrow(token);
      const expired = (claims.exp ?? 0) * 1000 < Date.now();
      if (claims.iss !== issuer || claims.aud !== projectId || expired) throw invalidToken();
      return toIdentity(claims);
    };
  }

  const keySet = keys ?? createRemoteJWKSet(new URL(GOOGLE_KEYS));
  return async (token) => {
    const { payload } = await jwtVerify(token, keySet, {
      issuer,
      audience: projectId,
      algorithms: ['RS256'],
      requiredClaims: ['sub', 'exp', 'iat'],
    }).catch((error: unknown) => {
      // 公開鍵を取れないのはこちらの障害。利用者のログインのせいにしない。
      if (isKeyFetchFailure(error)) throw error;
      throw invalidToken();
    });
    return toIdentity(payload);
  };
}

function isKeyFetchFailure(error: unknown): boolean {
  if (!(error instanceof errors.JOSEError)) return true;
  return error instanceof errors.JWKSTimeout || error.code === 'ERR_JOSE_GENERIC';
}

function decodeOrThrow(token: string): JWTPayload {
  try {
    return decodeJwt(token);
  } catch {
    throw invalidToken();
  }
}

const invalidToken = () =>
  new AppError('unauthenticated', 'ログインの有効期限が切れました。もう一度ログインしてください');

function toIdentity(claims: JWTPayload): Identity {
  if (!claims.sub) throw invalidToken();
  const { email, email_verified: verified, name, picture, auth_time: signedInAt } = claims;
  // 確認されていないメールアドレスを信じると、許可リストをすり抜けられる。
  if (typeof email !== 'string' || verified !== true) {
    throw new AppError(
      'email_unverified',
      '確認済みのメールアドレスがあるGoogleアカウントでログインしてください',
    );
  }
  return {
    uid: claims.sub,
    email: email.toLowerCase(),
    displayName: (typeof name === 'string' && name.trim()) || email.slice(0, email.indexOf('@')),
    photoUrl: typeof picture === 'string' && picture.startsWith('https://') ? picture : null,
    signedInAt: new Date(typeof signedInAt === 'number' ? signedInAt * 1000 : 0),
  };
}
