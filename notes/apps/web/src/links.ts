/**
 * 画面のURL。人が決める名前は、プロジェクトなら `/projects/`、ノートなら `notes/` のすぐ下にだけ置く。
 * ほかの場所は、名前とぶつかる心配をせずに、あとから足せる。
 */

/** いまのプランと、使ったAIの量が出る場所。 */
export const PLAN_PATH = '/account#plan';
/** 運営する人だけが開ける場所。ほかの画面からは、つながない。 */
export const ADMIN_PATH = '/admin';
export const COUPONS_PATH = `${ADMIN_PATH}/coupons`;
export const PEOPLE_PATH = `${ADMIN_PATH}/people`;
export const PUBLICATIONS_PATH = `${ADMIN_PATH}/publications`;

export const projectPath = (slug: string) => `/projects/${slug}`;
export const searchPath = (slug: string, words: string) =>
  words ? `${projectPath(slug)}?${new URLSearchParams({ q: words })}` : projectPath(slug);
export const notePath = (slug: string, title: string) =>
  `${projectPath(slug)}/notes/${encodeURIComponent(title)}`;
export const newNotePath = (slug: string) => `${projectPath(slug)}/new`;
export const settingsPath = (slug: string) => `${projectPath(slug)}/settings`;
export const provisionalPath = (slug: string) => `${projectPath(slug)}/provisional`;
/** AIに聞くチャット。IDを省くと、新しい会話。 */
export const chatPath = (slug: string, chatId?: string) =>
  `${projectPath(slug)}/chat${chatId ? `/${chatId}` : ''}`;
export const historyPath = (slug: string, noteId: string) =>
  `${projectPath(slug)}/history/${noteId}`;
/** 一般公開したノート。ログインしていない人も開く。 */
export const publicNotePath = (publicId: string) => `/p/${publicId}`;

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
