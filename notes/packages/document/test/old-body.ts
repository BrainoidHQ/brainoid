import type { NoteFacts } from '@brainoid/contract';
import type { Bytes } from '../src/server.ts';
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
