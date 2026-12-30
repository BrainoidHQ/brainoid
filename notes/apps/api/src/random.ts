import { randomInt } from 'node:crypto';

// 読み間違えやすい文字（0とo、1とlなど）を除く。
const LETTERS = 'abcdefghijkmnpqrstuvwxyz23456789';

/** 人が読み書きしても間違えにくい、意味のない名前を作る。秘密にするものには使わない。 */
export function randomLetters(length: number): string {
  let letters = '';
  for (let i = 0; i < length; i++) letters += LETTERS[randomInt(LETTERS.length)];
  return letters;
}
