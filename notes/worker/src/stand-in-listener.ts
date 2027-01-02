import { setTimeout as sleep } from 'node:timers/promises';
import type { Listener } from '@brainoid/notes-core';

/**
 * 手元の開発と画面の試験で使う、文字起こしの代役。録音は読まず、いつも同じ会話を聞いたことにする。
 * この会話から作る議事録は、AIの代役（stand-in.ts）が書く。
 */
const TALK: readonly [speaker: string, text: string][] = [
  ['a', 'では始めます。公開の日を決めましょう。'],
  ['b', '20日でどうですか。'],
  ['a', 'いいですね。公開は20日にします。'],
  ['b', 'トップの写真を3枚選ぶのと、見積もりを送るのが残っています。'],
  ['a', '見積もりは、私が送ります。'],
  ['b', 'では、写真は私が選びます。'],
];

export function createStandInListener(delayMs = 1_500): Listener {
  return {
    async listen(_source, { seconds, signal }) {
      await sleep(delayMs, undefined, { signal });
      const words = TALK.map(([speaker, text], index) => {
        const from = (seconds / TALK.length) * index;
        return { from, to: from + 1, speaker, text };
      });
      return { seconds, words };
    },
  };
}
