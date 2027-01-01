import type { PublicConfig } from '@brainoid/shared-contract';

let urls: PublicConfig['urls'] = { notes: location.origin, account: location.origin };

/** 製品ごとの住所は、起動したときに受け取る。 */
export function prepareUrls(value: PublicConfig['urls']): void {
  urls = value;
}

/** ログインして、このページへ戻ってくるURL。もうログインしていれば、そのまま戻る。 */
export const signInUrl = (path: string) => `/api/login/start?${new URLSearchParams({ to: path })}`;
/** Notesのページ。まだNotesに入っていなくても、ログインしていれば、そのまま開く。 */
export const notesUrl = (path = '/') => new URL(signInUrl(path), urls.notes).href;
/** ログインしていなくても開ける、Notesのページ。 */
export const openNotesUrl = (path: string) => new URL(path, urls.notes).href;
/** Accountのページ。名前、ログイン、AIの残高、退会は、ここにある。 */
export const accountUrl = (path = '/') => new URL(path, urls.account).href;
