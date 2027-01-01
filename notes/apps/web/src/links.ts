/**
 * 画面のURL。人が決める名前は、プロジェクトなら `/projects/`、ノートなら `notes/` のすぐ下にだけ置く。
 * ほかの場所は、名前とぶつかる心配をせずに、あとから足せる。
 */

/** 退会したあとに、Accountから戻ってくる場所。`#` の後ろに、退会した人の番号を付ける。 */
export const WITHDRAWN_PATH = '/withdrawn';
/** 読んでいるWebのページを保存する画面。`?url=…&title=…` を付けて、ほかのアプリから開く。 */
export const SAVE_PATH = '/save';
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

/** 入れた画像と録音の一覧と、容量を空ける場所。プロジェクトではなく、人ごとに分かれる。 */
export const FILES_PATH = '/files';
export const TRASH_PATH = `${FILES_PATH}?in=trash`;

/**
 * 一般公開したノートと一覧は、参加者が書く画面と同じURLで読める。
 * 参加者が、ほかの人からの見え方を確かめるときだけ、後ろに印を付ける。
 */
export const previewPath = (path: string) => `${path}?view=public`;
export const isPreview = (search: string) => new URLSearchParams(search).get('view') === 'public';

/** 貼り付けたノートのURLから、名前を取り出す。ノートのURLでなければnull。 */
export function readNoteUrl(text: string): { slug: string; title: string } | null {
  const path = URL.parse(text.trim(), location.origin)?.pathname ?? '';
  const [, slug, title] = path.match(/^\/projects\/([^/]+)\/notes\/([^/]+)\/?$/) ?? [];
  if (!slug || !title) return null;
  try {
    return { slug, title: decodeURIComponent(title) };
  } catch {
    return null;
  }
}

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
