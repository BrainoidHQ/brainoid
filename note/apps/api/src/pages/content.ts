import { type Bytes, ServerDocument } from '@brainoid/document/server';
import { and, asc, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import type { Queryable } from '../db/client.ts';
import { pageSnapshots, pages, pageUpdates } from '../db/schema.ts';
import { pageNotFound } from '../http/errors.ts';

/** 本文の保存と読み出し。画面からの更新も、サーバーの編集も、必ずここを通る。 */

export interface StoredUpdate {
  seq: number;
  update: Bytes;
}

/**
 * 更新を1つ足して、その通し番号を返す。ページが消えていればnull。
 * ページの行を押さえてから番号を振るので、何台で動いていても番号は飛ばず、前後しない。
 */
export async function appendUpdate(
  db: Queryable,
  pageId: string,
  update: Bytes,
  userId: string | null,
  /** AIが書いた分なら、その記録の番号。 */
  runId: string | null = null,
): Promise<number | null> {
  // 誰も書いていない書き換えでは、一覧の「新しく書いた順」を動かさない。
  const updatedAt = userId ? sql`now()` : pages.updatedAt;
  const value = Buffer.from(update.buffer, update.byteOffset, update.byteLength);
  // 知らせも同じ1文で送る。保存が確定しなければ、知らせも届かない。
  const { rows } = await db.execute<{ seq: string }>(sql`
    with page as (
      update ${pages} set last_seq = last_seq + 1, updated_at = ${updatedAt}
      where id = ${pageId} and deleted_at is null
      returning id, last_seq
    ), saved as (
      insert into ${pageUpdates} (page_id, seq, update, user_id, run_id)
      select id, last_seq, ${value}, ${userId}, ${runId}::uuid from page
      returning seq
    )
    select seq, pg_notify('brainoid', json_build_object(
      'type', 'updates', 'pageId', ${pageId}::text, 'seq', seq
    )::text) from saved
  `);
  return rows[0] ? Number(rows[0].seq) : null;
}

export async function updatesAfter(
  db: Queryable,
  pageId: string,
  seq: number,
  limit = 1_000,
): Promise<StoredUpdate[]> {
  return db
    .select({ seq: pageUpdates.seq, update: pageUpdates.update })
    .from(pageUpdates)
    .where(and(eq(pageUpdates.pageId, pageId), gt(pageUpdates.seq, seq)))
    .orderBy(asc(pageUpdates.seq))
    .limit(limit);
}

export interface LoadedDocument {
  document: ServerDocument;
  seq: number;
}

/** いちばん新しい写しに、その後の更新を重ねて、今の本文を作る。 */
export async function loadDocument(db: Queryable, pageId: string): Promise<LoadedDocument> {
  const [snapshot] = await db
    .select({ seq: pageSnapshots.seq, state: pageSnapshots.state })
    .from(pageSnapshots)
    .where(eq(pageSnapshots.pageId, pageId))
    .orderBy(desc(pageSnapshots.seq))
    .limit(1);
  const document = new ServerDocument(snapshot?.state);
  let seq = snapshot?.seq ?? 0;
  for (;;) {
    const batch = await updatesAfter(db, pageId, seq);
    for (const row of batch) {
      document.apply(row.update);
      seq = row.seq;
    }
    if (batch.length < 1_000) return { document, seq };
  }
}

export async function lockPage(tx: Queryable, pageId: string) {
  const [page] = await tx
    .select()
    .from(pages)
    .where(and(eq(pages.id, pageId), isNull(pages.deletedAt)))
    .for('update');
  if (!page) throw pageNotFound();
  return page;
}
