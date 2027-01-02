/**
 * 同じ名前とみなすかどうかの基準。ノートのタイトルにも、ユーザー名にも使う。
 * 全角と半角、大文字と小文字、空白の数の違いは無視する。
 * データベースの一意制約にも使うので、変えるときは既存の行の作り直しが要る。
 */
export const nameKey = (name: string) =>
  name.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();

/** ノートで `@AI` と書くと返事をする、AIの名前。人には使えない。 */
export const AI_NAME = 'AI';
export const isAiName = (name: string) => nameKey(name) === nameKey(AI_NAME);
