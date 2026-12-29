/** 画面のURL。「-」で始まる場所はページのタイトルではないので、ぶつからない。 */

/** いまのプランと、使ったAIの量が出る場所。 */
export const PLAN_PATH = '/account#plan';
export const COUPONS_PATH = '/account/coupons';
export const PEOPLE_PATH = '/account/people';
export const PUBLICATIONS_PATH = '/account/publications';

export const projectPath = (slug: string) => `/${slug}`;
export const searchPath = (slug: string, words: string) =>
  words ? `/${slug}?${new URLSearchParams({ q: words })}` : projectPath(slug);
export const newPagePath = (slug: string) => `/${slug}/-/new`;
export const settingsPath = (slug: string) => `/${slug}/-/settings`;
export const provisionalPath = (slug: string) => `/${slug}/-/provisional`;
export const pagePath = (slug: string, title: string) => `/${slug}/${encodeURIComponent(title)}`;
/** AIに聞くチャット。IDを省くと、新しい会話。 */
export const chatPath = (slug: string, chatId?: string) =>
  `/${slug}/-/chat${chatId ? `/${chatId}` : ''}`;
/** 一般公開したページ。ログインしていない人も開く。プロジェクトのURLは3文字以上なので、ぶつからない。 */
export const publicPagePath = (publicId: string) => `/p/${publicId}`;
export const historyPath = (slug: string, pageId: string) => `/${slug}/-/history/${pageId}`;

/** リンクの行き先。`[[/別のプロジェクト/ページ]]` と明示したときだけ、プロジェクトの外へ出る。 */
export function linkPath(slug: string, title: string): string {
  const outside = title.match(/^\/([^/]+)(?:\/(.+))?$/);
  if (!outside?.[1]) return pagePath(slug, title);
  const [, project, page] = outside;
  return page ? pagePath(project, page) : projectPath(project);
}

/** ページを開くときに添える印。改名した別のページに着いてしまうなら、新しく書き始める。 */
export const WANTS_NEW = 'wants-new';

/** つながりに関わる問い合わせの、共通の頭。本文が保存されるたびに、まとめて読み直す。 */
export const connectionsKey = (slug: string) => ['projects', slug, 'connections'];
