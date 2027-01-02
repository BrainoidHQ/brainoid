import { users } from '@brainoid/account-core';
import { DOCUMENT_FORMAT } from '@brainoid/notes-contract';
import { type Bytes, migrateDocument, ServerDocument } from '@brainoid/notes-document/server';
import type { Queryable } from '@brainoid/shared-server';
import { timed } from '@brainoid/shared-server';
import { and, asc, desc, eq, gt, sql } from 'drizzle-orm';
import { publish } from '../bus.ts';
import { heldByPerson, heldByRun } from '../projects/access.ts';
import { noteNotFound } from '../projects/missing.ts';
import { noteSnapshots, notes, noteUpdates, projectMembers, projects } from '../schema.ts';

/** 本文の保存と読み出し。画面からの更新も、サーバーの編集も、必ずここを通る。 */

/**
 * 本文が、このサーバーより新しい形式になっている。新しい版に入れ替わる途中で、古いサーバーに起きる。
 * 読んでも書いても壊すので、何もしない。少し待つと、新しいサーバーにつながる。
 */
export class NewerFormatError extends Error {
  override readonly name = 'NewerFormatError';
}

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

const heldByWriter = (noteId: string, userId: string) =>
  heldByPerson(userId, sql`(select project_id from notes where id = ${noteId})`);

/** ノートの行を先に押さえるときは、その前に、書く人の権限を押さえる。もう参加していなければ「見つからない」になる。 */
export async function holdWriter(tx: Queryable, noteId: string, userId: string): Promise<void> {
  const { rows } = await tx.execute(heldByWriter(noteId, userId));
  if (!rows.length) throw noteNotFound();
}

/**
 * 更新を1つ足して、その通し番号を返す。ノートが消えているか、書いた人か、AIに頼んだ人が、もう参加者でなければnull。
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
  // 権限は、保存と同じ1文で確かめて、確定するまで押さえる。押さえないと、番を待つ間に外された人の分が残る。
  const held = userId ? heldByWriter(noteId, userId) : runId ? heldByRun(runId) : sql`select 1`;
  const value = Buffer.from(update.buffer, update.byteOffset, update.byteLength);
  // 知らせも同じ1文で送る。保存が確定しなければ、知らせも届かない。
  const { rows } = await db.execute<{ seq: string }>(sql`
    with held as (${held}), note as (
      update ${notes} set last_seq = last_seq + 1, updated_at = ${updatedAt}
      where ${notes.id} = ${noteId} and ${notes.deletedAt} is null and exists (select 1 from held)
        and ${notes.format} = ${DOCUMENT_FORMAT}
      returning id, last_seq
    ), saved as (
      insert into ${noteUpdates} (note_id, seq, update, format, user_id, run_id)
      select id, last_seq, ${value}, ${DOCUMENT_FORMAT}, ${userId}, ${runId}::uuid from note
      returning seq
    )
    select seq, pg_notify('brainoid', json_build_object(
      'type', 'updates', 'noteId', ${noteId}::text, 'seq', seq
    )::text) from saved
  `);
  if (rows[0]) return Number(rows[0].seq);
  await checkFormat(db, noteId);
  return null;
}

/** このサーバーが読める形式か。古い形式なら、移せばよいのでfalse。 */
async function checkFormat(db: Queryable, noteId: string): Promise<boolean> {
  const [note] = await db.select({ format: notes.format }).from(notes).where(eq(notes.id, noteId));
  if (note && note.format > DOCUMENT_FORMAT) throw new NewerFormatError();
  return !note || note.format === DOCUMENT_FORMAT;
}

export async function updatesAfter(
  db: Queryable,
  noteId: string,
  seq: number,
  limit = 1_000,
): Promise<StoredUpdate[]> {
  const rows = await db
    .select({ seq: noteUpdates.seq, update: noteUpdates.update, format: noteUpdates.format })
    .from(noteUpdates)
    .where(and(eq(noteUpdates.noteId, noteId), gt(noteUpdates.seq, seq)))
    .orderBy(asc(noteUpdates.seq))
    .limit(limit);
  if (rows.some(({ format }) => format > DOCUMENT_FORMAT)) throw new NewerFormatError();
  return rows;
}

export interface LoadedDocument {
  document: ServerDocument;
  seq: number;
}

/** 今の本文を読む。古い形式なら、先に今の形式に移す。 */
export async function loadDocument(db: Queryable, noteId: string): Promise<LoadedDocument> {
  if (!(await checkFormat(db, noteId))) await db.transaction((tx) => holdNote(tx, noteId));
  return readUpdates(db, noteId);
}

/** いちばん新しい写しに、その後の更新を重ねる。 */
async function readUpdates(db: Queryable, noteId: string): Promise<LoadedDocument> {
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

type NoteRow = typeof notes.$inferSelect;

/**
 * ノートの行を押さえて返す。本文が古い形式なら、ここで今の形式に移す。
 * 移すための更新を1つ足すだけなので、元の更新は残る。同じノートを2台が同時に移すこともない。
 */
export async function holdNote(tx: Queryable, noteId: string): Promise<NoteRow | undefined> {
  const [note] = await tx.select().from(notes).where(eq(notes.id, noteId)).for('update');
  if (!note || note.format === DOCUMENT_FORMAT) return note;
  if (note.format > DOCUMENT_FORMAT) throw new NewerFormatError();
  const { document } = await readUpdates(tx, noteId);
  const update = timed(() =>
    note.lastSeq > 0 ? migrateDocument(document.encode(), note.format) : null,
  );
  document.destroy();
  const seq = update ? note.lastSeq + 1 : note.lastSeq;
  const [moved] = await tx
    .update(notes)
    .set({ format: DOCUMENT_FORMAT, lastSeq: seq })
    .where(eq(notes.id, noteId))
    .returning();
  if (update) {
    await tx.insert(noteUpdates).values({ noteId, seq, update });
    await publish(tx, { type: 'updates', noteId, seq });
  }
  return moved;
}

export async function lockNote(tx: Queryable, noteId: string): Promise<NoteRow> {
  const note = await holdNote(tx, noteId);
  if (!note || note.deletedAt) throw noteNotFound();
  return note;
}
