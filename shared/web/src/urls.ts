import type { PublicConfig } from '@brainoid/shared-contract';

let urls: PublicConfig['urls'] = {
  notes: location.origin,
  account: location.origin,
  drive: location.origin,
};

/** 製品ごとのアドレスは、起動したときに受け取る。 */
export function prepareUrls(value: PublicConfig['urls']): void {
  urls = value;
}

/** ログインして、このページへ戻ってくるURL。もうログインしていれば、そのまま戻る。 */
export const signInUrl = (path: string) => `/api/login/start?${new URLSearchParams({ to: path })}`;
/** Notesのページ。まだNotesに入っていなくても、ログインしていれば、そのまま開く。 */
export const notesUrl = (path = '/') => new URL(signInUrl(path), urls.notes).href;
/** ログインしていなくても開ける、Notesのページ。 */
export const openNotesUrl = (path: string) => new URL(path, urls.notes).href;
/** Driveのページ。画像と録音の一覧と、容量を空けるところは、ここにある。 */
export const driveUrl = (path = '/') => new URL(signInUrl(path), urls.drive).href;
/** ほかの道具に渡す、Driveのページ。ログインしていなければ、開いた人に、ログインの画面が出る。 */
export const openDriveUrl = (path: string) => new URL(path, urls.drive).href;
/** Accountのページ。名前、ログイン、AIの残高、退会は、ここにある。 */
export const accountUrl = (path = '/') => new URL(path, urls.account).href;
