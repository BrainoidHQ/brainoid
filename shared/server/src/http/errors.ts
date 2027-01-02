import type { ErrorBody, ErrorCode } from '@brainoid/contract';
import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { type Sign, sawSign } from '../guard/signs.ts';
import { log } from '../log.ts';

const STATUS: Record<ErrorCode, ContentfulStatusCode> = {
  bad_request: 400,
  unauthenticated: 401,
  stale_sign_in: 403,
  provider_unavailable: 403,
  invite_required: 403,
  account_disabled: 403,
  terms_required: 403,
  forbidden: 403,
  not_found: 404,
  slug_taken: 409,
  title_taken: 409,
  username_taken: 409,
  last_owner: 409,
  agent_changed: 409,
  ai_unavailable: 409,
  ai_busy: 429,
  ai_limit: 429,
  invite_invalid: 410,
  coupon_invalid: 410,
  coupon_too_long: 409,
  payment_unavailable: 503,
  too_large: 413,
  storage_full: 413,
  too_many_requests: 429,
  paused: 503,
  internal: 500,
};

/** 利用者にそのまま見せてよいエラー。messageは画面に表示される。 */
export class AppError extends Error {
  readonly code: ErrorCode;
  /** これだけ待てば、もう一度試してよい。わからなければundefined。 */
  readonly retryAfterMs: number | undefined;

  constructor(code: ErrorCode, message: string, retryAfterMs?: number) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }

  get status(): ContentfulStatusCode {
    return STATUS[this.code];
  }
}

/** 断ったもののうち、続くと攻撃かもしれないもの。相手には、ふつうの断り方と同じに見える。 */
export class Suspicious extends AppError {
  readonly sign: Sign;

  constructor(sign: Sign, code: ErrorCode, message: string) {
    super(code, message);
    this.sign = sign;
  }
}

/** 断ったことを伝える。思いがけない失敗は、中身をログにだけ残す。whoは、ログインしている人の番号。 */
export function respondWithError(c: Context, error: unknown, who?: string): Response {
  if (error instanceof Suspicious) sawSign(error.sign, who);
  const known = error instanceof AppError;
  if (!known) {
    log.error(
      { err: error, method: c.req.method, path: c.req.path, trace: c.req.header('traceparent') },
      '処理に失敗しました',
    );
  }
  const shown = known
    ? error
    : new AppError(
        'internal',
        'サーバーで問題が発生しました。しばらく待ってから、もう一度試してください',
      );
  const body: ErrorBody = { error: { code: shown.code, message: shown.message } };
  if (shown.retryAfterMs !== undefined) {
    c.header('Retry-After', String(Math.ceil(shown.retryAfterMs / 1000)));
  }
  return c.json(body, shown.status);
}

/** 参加していない人には、あるかどうかも教えない。 */
export const projectNotFound = () =>
  new Suspicious(
    'prowling',
    'not_found',
    'プロジェクトが見つかりません。URLが正しいか、プロジェクトに参加しているかを確認してください',
  );

export const noteNotFound = () =>
  new AppError('not_found', 'ノートが見つかりません。削除されたか、別のプロジェクトのノートです');
