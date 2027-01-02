import type { Queryable } from '@brainoid/shared-server';
import { publish as send } from '@brainoid/shared-server';

/** ログインと利用者のことで、開いている画面を確かめ直してもらう連絡。 */
export type AccountMessage =
  /** 運営する人が、この人の利用を止めた。開いている画面を、すべて確かめ直す。 */
  | { type: 'person'; userId: string }
  /** このログインを切った。同じログインで開いている画面を、すべて切る。 */
  | { type: 'login'; loginId: string }
  /** 全員をログアウトさせたか、サービスを止めた。開いている画面を、すべて確かめ直す。 */
  | { type: 'everyone' };

export const publish: (db: Queryable, message: AccountMessage) => Promise<void> = send;
