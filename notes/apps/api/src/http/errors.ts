import type { ErrorCode } from '@brainoid/contract';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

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
  too_large: 413,
  too_many_requests: 429,
  internal: 500,
  payment_unavailable: 503,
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

/** 参加していない人には、あるかどうかも教えない。 */
export const projectNotFound = () =>
  new AppError(
    'not_found',
    'プロジェクトが見つかりません。URLか、参加しているかを確かめてください',
  );

export const noteNotFound = () =>
  new AppError('not_found', 'ノートが見つかりません。削除されたか、別のプロジェクトのノートです');
