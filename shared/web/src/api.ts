import { type LoginState, PERSON_HEADER } from '@brainoid/account/contract';
import type { ErrorBody, ErrorCode, Me, PublicConfig } from '@brainoid/shared-contract';

/** 画面にそのまま出せる失敗。messageが空なら、伝えることはない。 */
export class Explained extends Error {}

/** サーバーが断ったか、つながらなかった。messageはサーバーが書いた文章か、通信の失敗。 */
export class ApiError extends Explained {
  readonly code: ErrorCode | 'offline';
  /** サーバーが、これだけ待ってから試してほしいと言った時間。言わなければ0。 */
  readonly retryAfterMs: number;

  constructor(code: ErrorCode | 'offline', message: string, retryAfterMs = 0) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

export const offline = () =>
  new ApiError('offline', '接続できません。通信状態を確認して、もう一度試してください');

/** 少し待てば通るはずの断られ方か。長く待つものは、待たずに、そのまま伝える。 */
export const isBriefWait = (error: unknown, limitMs: number): error is ApiError =>
  error instanceof ApiError && error.code === 'too_many_requests' && error.retryAfterMs <= limitMs;

/** 続けて多くのことをして、少し待つように言われたら、待って送り直す。 */
export async function patiently<T>(call: () => Promise<T>): Promise<T> {
  for (let times = 0; ; times++) {
    try {
      return await call();
    } catch (error) {
      if (times >= WAIT_TIMES || !isBriefWait(error, WAIT_MAX_MS)) throw error;
      const wait = Math.max(error.retryAfterMs, 1_000);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}
const WAIT_MAX_MS = 60_000;
const WAIT_TIMES = 20;

/** この画面を使っている人。cookieが別の人のものに替わっていたら、サーバーが断る。 */
let speaker: string | null = null;
export function speakAs(uid: string | null): void {
  speaker = uid;
}
let signedOut = () => {};
/** ログインが切れているか、別の人に替わっているとわかったときに呼ぶ。 */
export function onSignedOut(notify: () => void): void {
  signedOut = notify;
}

export async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const response = await fetch(`/api${path}`, {
    method,
    headers: {
      // 管理画面の入口（IAP）のログインが切れていたら、ログインの画面へ転送せずに、401で断ってもらう。
      'X-Requested-With': 'XMLHttpRequest',
      ...(speaker ? { [PERSON_HEADER]: speaker } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    // 消す、閉じる、を押した直後に、ほかの製品の画面へ移っても、最後まで届ける。
    keepalive: method === 'DELETE',
  }).catch(() => {
    throw offline();
  });
  if (response.ok) return response;
  const json: unknown = await response.json().catch(() => null);
  const error = (json as ErrorBody | null)?.error;
  if (error?.code === 'unauthenticated') signedOut();
  if (!error && response.status === 401) {
    throw new ApiError(
      'unauthenticated',
      'ログインの有効期限が切れました。ページを再読み込みしてください',
    );
  }
  throw new ApiError(
    error?.code ?? 'internal',
    error?.message ?? 'サーバーが応答しません。しばらく待ってから、もう一度試してください',
    Number(response.headers.get('Retry-After') ?? 0) * 1000,
  );
}

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await send(method, path, body);
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

/** どの製品の画面も使う問い合わせ。製品だけのものは、それぞれの api.ts にある。 */
export const sessionApi = {
  config: () => request<PublicConfig>('GET', '/config'),
  getLogin: () => request<LoginState>('GET', '/login'),
  signOut: () => request<void>('DELETE', '/login'),
  openSession: () => request<Me>('POST', '/session'),
  agree: (version: string) => request<Me>('POST', '/session/agree', { version }),
};
