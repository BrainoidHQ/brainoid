import { LOGIN_FAILED } from '@brainoid/account/contract';

/** ログインを選んだページ。ほかのアドレスへ行って戻るまで、このタブに覚えておく。 */
const STORED = 'brainoid-signing-in';

/**
 * ログインの前に呼ぶ。placeは、URLのアドレスより後ろ。
 * #より後ろはサーバーに送らないので、招待の合い言葉も、サーバーの記録に残らない。
 */
export function rememberSigningIn(place: string): void {
  try {
    sessionStorage.setItem(STORED, place);
  } catch {
    // 覚えておけなければ、戻ったあとに、もう一度リンクを開いてもらう。
  }
}

/** ログインが済んだら呼ぶ。済むまでは、行ったり来たりしても覚えておく。 */
export function forgetSigningIn(): void {
  try {
    sessionStorage.removeItem(STORED);
  } catch {
    // 覚えていない。
  }
}

function recall(): string | null {
  try {
    return sessionStorage.getItem(STORED);
  } catch {
    return null;
  }
}

/** 戻ってきたページのURLを、ログインを選んだときのものに直す。 */
function comeBack() {
  const url = new URL(location.href);
  const hasLoginFailed = url.searchParams.has(LOGIN_FAILED);
  if (hasLoginFailed) url.searchParams.delete(LOGIN_FAILED);
  const place = recall();
  const from = place === null ? null : new URL(place, url);
  if (from?.pathname === url.pathname) url.hash ||= from.hash;
  if (url.href !== location.href) history.replaceState(history.state, '', url);
  return { hasLoginFailed, signedInAt: from?.pathname ?? null };
}

/**
 * hasLoginFailed: ログインを終えられずに戻ってきたか。
 * signedInAt: ログインを選んで、戻ってきたページ。一般公開したノートなら、参加していない人に、招待が要ることを伝える。
 */
export const { hasLoginFailed, signedInAt } = comeBack();
