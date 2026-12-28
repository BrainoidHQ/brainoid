export interface LineChange {
  kind: 'added' | 'removed';
  text: string;
}

/** これより長い違いは、1行ずつ突き合わせずに、すべて入れ替わったとみなす。 */
const COMPARED_MAX = 500;

/** 変わった行だけを、上から順に並べる。同じところに残った行は出さない。 */
export function compareLines(before: readonly string[], after: readonly string[]): LineChange[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  const shorter = Math.min(before.length, after.length) - start;
  while (end < shorter && before.at(-1 - end) === after.at(-1 - end)) end++;
  const old = before.slice(start, before.length - end);
  const now = after.slice(start, after.length - end);
  const removed = (text: string): LineChange => ({ kind: 'removed', text });
  const added = (text: string): LineChange => ({ kind: 'added', text });
  if (Math.max(old.length, now.length) > COMPARED_MAX) {
    return [...old.map(removed), ...now.map(added)];
  }

  // same[i][j]は、oldのi行目から後ろと、nowのj行目から後ろで、同じ順に残っている行の数。
  const same = Array.from({ length: old.length + 1 }, () => new Uint16Array(now.length + 1));
  const at = (i: number, j: number) => same[i]?.[j] ?? 0;
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = now.length - 1; j >= 0; j--) {
      const row = same[i];
      if (row)
        row[j] = old[i] === now[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const changes: LineChange[] = [];
  let i = 0;
  let j = 0;
  while (i < old.length || j < now.length) {
    if (i < old.length && j < now.length && old[i] === now[j]) {
      i++;
      j++;
    } else if (i < old.length && (j >= now.length || at(i + 1, j) >= at(i, j + 1))) {
      changes.push(removed(old[i++] ?? ''));
    } else changes.push(added(now[j++] ?? ''));
  }
  return changes;
}
