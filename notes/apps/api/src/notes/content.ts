import { type Bytes, ServerDocument } from '@brainoid/document/server';
import { and, asc, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import type { Queryable } from '../db/client.ts';
import {
  noteSnapshots,
  notes,
  noteUpdates,
  projectMembers,
  projects,
  users,
} from '../db/schema.ts';
import { noteNotFound } from '../http/errors.ts';
import { timed } from '../limits/work.ts';

/** 本文の保存と読み出し。画面からの更新も、サーバーの編集も、必ずここを通る。 */

export interface StoredUpdate {
  seq: number;
  update: Bytes;
}

/** このノートのプロジェクトに、この人がいま参加しているか。開くときも、保存するときも、同じ決まりで確かめる。 */
export const isOpenableBy = (userId: string) => sql`exists (
  select 1 from ${projectMembers}
  join ${projects} on ${projects.id} = ${projectMembers.projectId}
  join ${users} on ${users.id} = ${projectMembers.userId}
  where ${projectMembers.projectId} = ${notes.projectId} and ${projectMembers.userId} = ${userId}
    and ${projects.deletedAt} is null and ${users.disabledAt} is null
)`;

/**
 * 更新を1つ足して、その通し番号を返す。ノートが消えているか、書いた人がもう参加者でなければnull。
 * ノートの行を押さえてから番号を振るので、何台で動いていても番号は飛ばず、前後しない。
 */
export async function appendUpdate(
  db: Queryable,
  noteId: string,
  update: Bytes,
  userId: string | null,
  /** AIが書いた分なら、その記録の番号。 */
  runId: string | null = null,
): Promise<number | null> {
  // 誰も書いていない書き換えでは、一覧の「新しく書いた順」を動かさない。
  const updatedAt = userId ? sql`now()` : notes.updatedAt;
  // 権限は、保存と同じ1文で確かめる。先に確かめると、保存するまでの間に外された人の分が残る。
  const isAllowed = userId ? isOpenableBy(userId) : sql`true`;
  const value = Buffer.from(update.buffer, update.byteOffset, update.byteLength);
  // 知らせも同じ1文で送る。保存が確定しなければ、知らせも届かない。
  const { rows } = await db.execute<{ seq: string }>(sql`
    with note as (
      update ${notes} set last_seq = last_seq + 1, updated_at = ${updatedAt}
      where ${notes.id} = ${noteId} and ${notes.deletedAt} is null and ${isAllowed}
      returning id, last_seq
    ), saved as (
      insert into ${noteUpdates} (note_id, seq, update, user_id, run_id)
      select id, last_seq, ${value}, ${userId}, ${runId}::uuid from note
      returning seq
    )
    select seq, pg_notify('brainoid', json_build_object(
      'type', 'updates', 'noteId', ${noteId}::text, 'seq', seq
    )::text) from saved
  `);
  return rows[0] ? Number(rows[0].seq) : null;
}

export async function updatesAfter(
  db: Queryable,
  noteId: string,
  seq: number,
  limit = 1_000,
): Promise<StoredUpdate[]> {
  return db
    .select({ seq: noteUpdates.seq, update: noteUpdates.update })
    .from(noteUpdates)
    .where(and(eq(noteUpdates.noteId, noteId), gt(noteUpdates.seq, seq)))
    .orderBy(asc(noteUpdates.seq))
    .limit(limit);
}

export interface LoadedDocument {
  document: ServerDocument;
  seq: number;
}

/** いちばん新しい写しに、その後の更新を重ねて、今の本文を作る。 */
export async function loadDocument(db: Queryable, noteId: string): Promise<LoadedDocument> {
  const [snapshot] = await db
    .select({ seq: noteSnapshots.seq, state: noteSnapshots.state })
    .from(noteSnapshots)
    .where(eq(noteSnapshots.noteId, noteId))
    .orderBy(desc(noteSnapshots.seq))
    .limit(1);
  const document = timed(() => new ServerDocument(snapshot?.state));
  let seq = snapshot?.seq ?? 0;
  for (;;) {
    const batch = await updatesAfter(db, noteId, seq);
    for (const row of batch) {
      timed(() => document.apply(row.update));
      seq = row.seq;
    }
    if (batch.length < 1_000) return { document, seq };
  }
}

export async function lockNote(tx: Queryable, noteId: string) {
  const [note] = await tx
    .select()
    .from(notes)
    .where(and(eq(notes.id, noteId), isNull(notes.deletedAt)))
    .for('update');
  if (!note) throw noteNotFound();
  return note;
}
