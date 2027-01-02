import type { NoteFacts } from '@brainoid/notes-contract';
import type { Bytes } from '../src/server.ts';
import format1 from './format-1.json' with { type: 'json' };
import layout3 from './layout-3.json' with { type: 'json' };

const bytes = (base64: string): Bytes => new Uint8Array(Buffer.from(base64, 'base64'));

/**
 * 前の版の `@lexical/y` が実際に書いた、今の版では読めない形式の本文。
 * draftは、この本文を開いていた画面が書いて、まだ送れていない更新。
 */
export const OLD_BODY = {
  state: bytes(layout3.state),
  draft: bytes(layout3.draft),
  markdown: layout3.markdown,
  facts: layout3.facts satisfies NoteFacts,
};

/** 番号1の形式の本文。表や番号付きリストが、記号のまま、ふつうの行に書いてある。 */
export const FORMAT_1 = {
  state: bytes(format1.state),
  draft: bytes(format1.draft),
  facts: format1.facts satisfies NoteFacts,
};
