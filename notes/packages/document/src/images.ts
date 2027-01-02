import { fileIdOf, scanReferences } from './references.ts';

/** 画像のURLの見分け方と、「![](https://…)」だけが書かれた文字の読み書き。 */

const GYAZO = /^https:\/\/(?:i\.)?gyazo\.com\/([0-9a-f]{32})(?:\/raw)?$/;
const EXTENSION = /^https:\/\/[^?#]+\.(?:png|jpe?g|gif|svg|webp|avif)(?:[?#].*)?$/i;
/** 「/wiki/ファイル:宮沢賢治.jpg」は、名前が.jpgで終わっていても、画像を説明するページ。 */
const WIKI_FILE = /\/wiki\/[^/?#][^/?#:]*:[^/?#]*$/;

/** 画像として画面に出せるURLか。httpの画像は、ブラウザーが読み込まない。 */
export const isShowable = (url: string): boolean =>
  url.startsWith('https://') || fileIdOf(url) !== null;

/** 画像を指していると分かるURLなら、画像を直に読めるURL。入れた画像なら、そのまま返す。 */
export function imageSource(url: string): string | null {
  if (fileIdOf(url)) return url;
  const gyazo = url.match(GYAZO)?.[1];
  if (gyazo) return `https://gyazo.com/${gyazo}/raw`;
  return EXTENSION.test(url) && !WIKI_FILE.test(url) ? url : null;
}

/** このURLの画像を表す文字。画像として出せないURLならnull。 */
export function imageText(url: string): string | null {
  const text = `![](${imageSource(url) ?? url})`;
  return readImage(text) && text;
}

/** 画像だけが書かれた文字なら、その画像。 */
export function readImage(text: string): { url: string; alt: string } | null {
  const [found] = scanReferences(text);
  if (found?.target.kind !== 'image' || found.start !== 0 || found.end !== text.length) return null;
  const { url, alt } = found.target;
  return isShowable(url) ? { url, alt } : null;
}
