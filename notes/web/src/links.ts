import { notePath, projectPath } from '@brainoid/shared-web/links.ts';

/** ほかの製品の画面や、共通の部品からも開く場所。 */
export {
  notePath,
  previewPath,
  projectPath,
  settingsPath,
  WITHDRAWN_PATH,
} from '@brainoid/shared-web/links.ts';

/**
 * 画面のURL。人が決める名前は、プロジェクトなら `/projects/`、ノートなら `notes/` のすぐ下にだけ置く。
 * ほかの場所は、名前とぶつかる心配をせずに、あとから足せる。
 */

/** 読んでいるWebのページを保存する画面。`?url=…&title=…` を付けて、ほかのアプリから開く。 */
export const SAVE_PATH = '/save';

export const searchPath = (slug: string, words: string) =>
  words ? `${projectPath(slug)}?${new URLSearchParams({ q: words })}` : projectPath(slug);
export const newNotePath = (slug: string) => `${projectPath(slug)}/new`;
export const provisionalPath = (slug: string) => `${projectPath(slug)}/provisional`;
/** AIに聞くチャット。IDを省くと、新しい会話。 */
export const chatPath = (slug: string, chatId?: string) =>
  `${projectPath(slug)}/chat${chatId ? `/${chatId}` : ''}`;
export const historyPath = (slug: string, noteId: string) =>
  `${projectPath(slug)}/history/${noteId}`;

/** 入れた画像と録音。本文には、この下の番号で書いてある。見る画面はDriveにあり、開くとそこへ移る。 */
export const FILES_PATH = '/files';

/** 上の previewPath で開いたか。 */
export const isPreview = (search: string) => new URLSearchParams(search).get('view') === 'public';

/** リンクの行き先。`[[/別のプロジェクト/ノート]]` と明示したときだけ、プロジェクトの外へ出る。 */
export function linkPath(slug: string, title: string): string {
  const outside = title.match(/^\/([^/]+)(?:\/(.+))?$/);
  if (!outside?.[1]) return notePath(slug, title);
  const [, project, note] = outside;
  return note ? notePath(project, note) : projectPath(project);
}

/** ノートを開くときに添える印。改名した別のノートに着いてしまうなら、新しく書き始める。 */
export const WANTS_NEW = 'wants-new';

/** つながりに関わる問い合わせの、共通の頭。本文が保存されるたびに、まとめて読み直す。 */
export const connectionsKey = (slug: string) => ['projects', slug, 'connections'];
