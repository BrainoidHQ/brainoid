import { noteTitleSchema } from '@brainoid/notes-contract';
import { describe, expect, it } from 'vitest';
import { linkedTitles, noteLink, scanReferences } from '../src/index.ts';

describe('ノートへのリンク', () => {
  it('使えるタイトルなら、どんな記号が入っていても、[[ ]] で囲むだけで、そのノートへのリンクになる', () => {
    const pieces = [
      ...['a', 'あ', '1', ' ', '/', '／', '.', '@', '＠', '#', '!', '(', ')', '*', '_', '`', '~'],
      ...[
        '|',
        '\\',
        ':',
        '：',
        '::',
        '<',
        '&',
        '"',
        '.icon',
        '．icon',
        'AI',
        'https://example.com',
      ],
    ];
    const titles = pieces.flatMap((a) =>
      pieces.flatMap((b) => ['', ...pieces].map((c) => a + b + c)),
    );
    let checked = 0;
    for (const written of titles) {
      const title = noteTitleSchema.safeParse(written).data;
      if (title === undefined) continue;
      checked++;
      const text = `前の${noteLink(title)}後`;
      expect(
        scanReferences(text).map(({ target }) => target),
        title,
      ).toEqual([{ kind: 'note', title, isMention: false }]);
      expect(linkedTitles(text), title).toEqual([title]);
    }
    expect(checked).toBeGreaterThan(10_000);
  });
});
