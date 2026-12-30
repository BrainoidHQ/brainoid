import { NAMELESS, type SignInProvider } from '@brainoid/contract';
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
  /** 本人のものと確かめられたメールアドレス。なければnull。 */
  email: string | null;
  displayName: string;
  photoUrl: string | null;
  /** 最後にログインの操作をした時刻。開いたままの画面が通行証を新しくしても、変わらない。 */
  signedInAt: Date;
  /** この通行証が切れる時刻。つないだままの画面も、ここで切り、新しい通行証でつなぎ直してもらう。 */
  expiresAt: Date;
}

export type VerifyToken = (token: string) => Promise<Identity>;

const GOOGLE_KEYS =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

/** 通行証に書かれる、サービスの名前。 */
const PROVIDER_IDS: Record<SignInProvider, string> = {
  google: 'google.com',
  github: 'github.com',
};

export interface VerifierOptions {
  projectId: string;
  emulatorUrl?: string | undefined;
  /** ログインに使えるサービス。 */
  providers: readonly SignInProvider[];
  /** テストで差し替える公開鍵。 */
  keys?: JWTVerifyGetKey;
}

export function createVerifier(options: VerifierOptions): VerifyToken {
  const { projectId, emulatorUrl, keys } = options;
  const issuer = `https://securetoken.google.com/${projectId}`;
  const allowed = new Set<unknown>(options.providers.map((provider) => PROVIDER_IDS[provider]));

  if (emulatorUrl) {
    return async (token) => {
      const claims = decodeOrThrow(token);
      const expired = (claims.exp ?? 0) * 1000 < Date.now();
      if (claims.iss !== issuer || claims.aud !== projectId || expired) throw invalidToken();
      return toIdentity(claims, allowed);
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
    return toIdentity(payload, allowed);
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

function toIdentity(claims: JWTPayload, allowed: ReadonlySet<unknown>): Identity {
  if (!claims.sub) throw invalidToken();
  // 利用者の一覧は、ほかの製品と共用する。そちらのログインの方法で、ここに入れてしまわないようにする。
  if (!allowed.has(readProvider(claims))) {
    throw new AppError(
      'provider_unavailable',
      'このログインの方法は、使えなくなりました。ログアウトして、別の方法でログインしてください',
    );
  }
  const { name, picture, auth_time: signedInAt, exp = 0 } = claims;
  // 確かめられていないメールアドレスは、ないものとして扱う。GitHubから来たものは、本人のものとは限らない。
  // 信じると、許可リストをすり抜けたり、運営する人や、ほかの人になりすませたりする。
  const email =
    typeof claims.email === 'string' && claims.email_verified === true
      ? claims.email.toLowerCase()
      : null;
  return {
    uid: claims.sub,
    email,
    displayName:
      (typeof name === 'string' && name.trim()) || email?.slice(0, email.indexOf('@')) || NAMELESS,
    photoUrl: typeof picture === 'string' && picture.startsWith('https://') ? picture : null,
    signedInAt: new Date(typeof signedInAt === 'number' ? signedInAt * 1000 : 0),
    expiresAt: new Date(exp * 1000),
  };
}

/** このログインに使ったサービス。ほかのサービスも足してある人でも、いま使ったものだけが入る。 */
function readProvider({ firebase }: JWTPayload): unknown {
  return typeof firebase === 'object' && firebase !== null && 'sign_in_provider' in firebase
    ? firebase.sign_in_provider
    : undefined;
}
