import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from 'jose';
import { Suspicious } from '../http/errors.ts';
import { isKeyFetchFailure } from './verify.ts';

/**
 * 管理画面の入口（Google CloudのIdentity-Aware Proxy）が、通した人のことを書いて付ける証明書を確かめる。
 *
 * 入口が外れていても、別の道から届いても、ここで断る。返すのは、確かめられたメールアドレス。
 * その人が運営する人かどうかは、まだわからない（http/admin.ts）。
 */
export type VerifyOperator = (assertion: string | undefined) => Promise<string>;

/** 入口が必ず書き直すヘッダー。外から付けて送っても、ここまでは届かない。 */
export const IAP_HEADER = 'X-Goog-IAP-JWT-Assertion';
const IAP_KEYS = 'https://www.gstatic.com/iap/verify/public_key-jwk';
export const IAP_ISSUER = 'https://cloud.google.com/iap';
/** Google Cloudの文書が決めている、時計のずれの許し方。 */
const CLOCK_SKEW_SECONDS = 30;

export interface OperatorVerifierOptions {
  /** 入口が守っているサーバーの名前。ほかのサーバーに向けた証明書を、使い回させない。 */
  audience: string;
  /** テストで差し替える公開鍵。 */
  keys?: JWTVerifyGetKey;
}

export function createOperatorVerifier({
  audience,
  keys = createRemoteJWKSet(new URL(IAP_KEYS)),
}: OperatorVerifierOptions): VerifyOperator {
  return async (assertion) => {
    if (!assertion) throw notThroughEntrance();
    const { payload } = await jwtVerify(assertion, keys, {
      issuer: IAP_ISSUER,
      audience,
      algorithms: ['ES256'],
      requiredClaims: ['exp', 'iat'],
      clockTolerance: CLOCK_SKEW_SECONDS,
    }).catch((error: unknown) => {
      if (isKeyFetchFailure(error)) throw error;
      throw notThroughEntrance();
    });
    if (typeof payload.email !== 'string') throw notThroughEntrance();
    return payload.email.toLowerCase();
  };
}

// 401にすると、画面は、読み込み直せば直ると伝える。ここで断るのは、読み込み直しても直らないもの。
const notThroughEntrance = () =>
  new Suspicious('around-entrance', 'forbidden', '管理画面の入口を通ったことを、確かめられません');
