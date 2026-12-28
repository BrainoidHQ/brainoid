import { editDocument } from '@brainoid/document/server';
import type { Database } from '../db/client.ts';
import { appendUpdate, loadDocument, lockPage } from './content.ts';
import { indexPage } from './indexing.ts';

/** サーバーから本文を書き換える。人の操作でなければ、userIdはnull。 */
export async function editPage(
  db: Database,
  pageId: string,
  userId: string | null,
  $edit: () => void,
): Promise<void> {
  const edited = await db.transaction(async (tx) => {
    await lockPage(tx, pageId);
    const { document, seq } = await loadDocument(tx, pageId);
    const state = seq > 0 ? document.encode() : null;
    document.destroy();
    const update = editDocument(state, $edit);
    return update !== null && (await appendUpdate(tx, pageId, update, userId)) !== null;
  });
  if (edited) await indexPage(db, pageId);
}
