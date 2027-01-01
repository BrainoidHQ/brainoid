/** 製品をまたいで開く場所。1つの製品の中だけで使うURLは、その製品に置く。 */

/** 残高が出る場所。Notesの画面から開くと、Accountの同じ場所へ移る。 */
export const BALANCE_PATH = '/account#balance';
/** 退会したあとに、Accountから戻ってくる場所。`#` の後ろに、退会した人の番号を付ける。 */
export const WITHDRAWN_PATH = '/withdrawn';
/** 入れた画像と録音の一覧と、容量を空ける場所。プロジェクトではなく、人ごとに分かれる。 */
export const FILES_PATH = '/files';

export const projectPath = (slug: string) => `/projects/${slug}`;
export const settingsPath = (slug: string) => `${projectPath(slug)}/settings`;
