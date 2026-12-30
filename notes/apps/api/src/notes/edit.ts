import type { FactsStore } from '@brainoid/document';
import { editDocument } from '@brainoid/document/server';
import type { Database, Queryable } from '../db/client.ts';
import { timed } from '../limits/work.ts';
import { appendUpdate, holdWriter, loadDocument, lockNote } from './content.ts';
import { indexNote } from './indexing.ts';

/** サーバーから、本文と欄を書き換える。人の操作でなければ、userIdはnull。 */
export async function editNote(
  db: Database,
  noteId: string,
  userId: string | null,
  $edit: () => void,
  editFacts?: (facts: FactsStore) => void,
): Promise<void> {
  const isEdited = await db.transaction((tx) => editHeld(tx, noteId, userId, $edit, editFacts));
  if (isEdited) await indexNote(db, noteId);
}

/** 呼んだ側のトランザクションの中で書き換える。変わったかを返す。 */
export async function editHeld(
  tx: Queryable,
  noteId: string,
  userId: string | null,
  $edit: () => void,
  editFacts?: (facts: FactsStore) => void,
): Promise<boolean> {
  if (userId) await holdWriter(tx, noteId, userId);
  await lockNote(tx, noteId);
  const { document, seq } = await loadDocument(tx, noteId);
  const update = timed(() => editDocument(seq > 0 ? document.encode() : null, $edit, editFacts));
  document.destroy();
  return update !== null && (await appendUpdate(tx, noteId, update, userId)) !== null;
}
