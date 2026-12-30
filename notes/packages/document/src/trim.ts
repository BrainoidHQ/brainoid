/**
 * 文字の端に続く、決まった文字を落とす。
 *
 * `/ +$/` のような正規表現は使わない。途中に長く続く空白があるだけで、長さの2乗の時間がかかる。
 */
export function trimEndOf(text: string, characters: string): string {
  let end = text.length;
  while (end > 0 && characters.includes(text[end - 1] as string)) end--;
  return text.slice(0, end);
}

export function trimOf(text: string, characters: string): string {
  let start = 0;
  while (start < text.length && characters.includes(text[start] as string)) start++;
  return trimEndOf(text.slice(start), characters);
}
