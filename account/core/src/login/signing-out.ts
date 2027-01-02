import type { Queryable } from '@brainoid/shared-server';
import { publish } from '../bus.ts';

/** ログインを切る。切ったログインで同期サーバーにつないでいる画面も、その場で切れる。 */
export const cutLogins = (
  db: Queryable,
  end: (tx: Queryable) => Promise<string[]>,
): Promise<void> =>
  db.transaction(async (tx) => {
    for (const loginId of await end(tx)) await publish(tx, { type: 'login', loginId });
  });
