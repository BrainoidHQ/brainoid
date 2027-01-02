import type { AccountMessage } from '@brainoid/account-core';
import type { Queryable } from '@brainoid/shared-server';
import { publish as send } from '@brainoid/shared-server';

/** ノートのことで、同期サーバーと、開いている画面に知らせる連絡。 */
export type NotesMessage =
  | AccountMessage
  /** 本文の更新を、この番号まで保存した。 */
  | { type: 'updates'; noteId: string; seq: number }
  /** タイトルが変わったか、ノートが消えた・戻った。 */
  | { type: 'note'; noteId: string }
  /** AIの返事の状態が変わった。 */
  | { type: 'replies'; noteId: string }
  /** この名前のノートにつながるノートが変わった。 */
  | { type: 'links'; projectId: string; keys: string[] }
  /** 参加者かプロジェクトが変わった。開いている人の権限を確かめ直す。 */
  | { type: 'access'; projectId: string }
  | {
      type: 'presence';
      from: string;
      noteId: string;
      sessionId: string;
      user: unknown;
      cursor: unknown;
    }
  | { type: 'left'; from: string; noteId: string; sessionId: string }
  /** このノートを開いた。いる人は、自分の場所を知らせてほしい。 */
  | { type: 'who'; from: string; noteId: string };

export const publish: (db: Queryable, message: NotesMessage) => Promise<void> = send;
