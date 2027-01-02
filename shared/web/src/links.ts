/** 製品をまたいで開く場所。1つの製品の中だけで使うURLは、その製品に置く。 */

/** 残高が出る場所。Notesの画面から開くと、Accountの同じ場所へ移る。 */
export const BALANCE_PATH = '/account#balance';
/** Brainoid Plusの節。これも、Accountの同じ場所へ移る。 */
export const PLUS_PATH = '/account#plus';
/** 退会したあとに、Accountから戻ってくる場所。`#` の後ろに、退会した人の番号を付ける。 */
export const WITHDRAWN_PATH = '/withdrawn';

export const projectPath = (slug: string) => `/projects/${slug}`;
export const settingsPath = (slug: string) => `${projectPath(slug)}/settings`;
export const notePath = (slug: string, title: string) =>
  `${projectPath(slug)}/notes/${encodeURIComponent(title)}`;

/**
 * 一般公開したノートと一覧は、参加者が書く画面と同じURLで読める。
 * 参加者が、ほかの人からの見え方を確かめるときだけ、後ろに印を付ける。
 */
export const previewPath = (path: string) => `${path}?view=public`;
