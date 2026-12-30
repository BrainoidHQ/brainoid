import {
  isTypeRelation,
  type LinkSuggestion,
  noteKey,
  noteTitleSchema,
  type ProjectSummary,
} from '@brainoid/contract';
import { toName } from '@brainoid/document';
import { and, asc, eq, sql } from 'drizzle-orm';
import { publish } from '../bus.ts';
import type { Database, Queryable } from '../db/client.ts';
import { linkSuggestions } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { TYPE_NAME } from '../notes/indexing.ts';
import { findNoteByTitle, getNote, TYPES } from '../notes/notes.ts';
import { holdRun, withAccess } from '../projects/access.ts';

/** エージェントが見つけた、つながりの提案。人が足すまでは、どの一覧にも影響しない。 */

export async function suggestLink(
  db: Database,
  project: ProjectSummary,
  runId: string,
  input: { note: string; relation: string; target: string },
): Promise<{ text: string; isNew: boolean }> {
  const refuse = (text: string) => ({ text, isNew: false });
  const note = await findNoteByTitle(db, project, input.note);
  if (!note) return refuse(`「${input.note}」というノートはありません。`);
  const isType = isTypeRelation(input.relation);
  const relation = isType ? TYPE_NAME : toName(input.relation);
  const target = noteTitleSchema.safeParse(input.target);
  if (relation === null || !target.success || target.data.startsWith('/')) {
    return refuse('関係名か、つなぐ先の名前に、使えない文字があります。');
  }
  const targetKey = noteKey(target.data);
  if (targetKey === noteKey(note.title)) return refuse('同じノートどうしは、つなげません。');

  const { rows } = await db.execute<{ is_linked: boolean; is_typed: boolean }>(sql`
    select
      exists (
        select 1 from links where source_id = ${note.id} and target_key = ${targetKey}
          and relation_key = ${noteKey(relation)}
      ) as is_linked,
      exists (
        select 1 from links where source_id = ${note.id} and relation_key in ${TYPES}
      ) as is_typed
  `);
  if (rows[0]?.is_linked) return refuse('そのつながりは、もう書かれています。');
  if (isType && rows[0]?.is_typed) return refuse('このノートには、もう型があります。');
  const isNew = await db.transaction(async (tx) => {
    await holdRun(tx, runId);
    const [created] = await tx
      .insert(linkSuggestions)
      .values({
        noteId: note.id,
        runId,
        relationKey: noteKey(relation),
        relationName: relation,
        targetKey,
        targetTitle: target.data,
      })
      .onConflictDoNothing()
      .returning({ id: linkSuggestions.id });
    if (created) await publish(tx, { type: 'replies', noteId: note.id });
    return created !== undefined;
  });
  if (!isNew) return refuse('そのつながりは、前に提案しています。');
  return {
    text: `「${note.title}」に提案しました。人が確かめてから、足されます。`,
    isNew: true,
  };
}

/** まだ決めていない提案。提案のあとに人が自分で書いたものと、型を決めたノートの型は、出さない。 */
export async function listSuggestions(
  db: Queryable,
  project: ProjectSummary,
  noteId: string,
): Promise<LinkSuggestion[]> {
  await getNote(db, project, noteId);
  return db
    .select({
      id: linkSuggestions.id,
      relation: linkSuggestions.relationName,
      target: linkSuggestions.targetTitle,
    })
    .from(linkSuggestions)
    .where(
      and(
        eq(linkSuggestions.noteId, noteId),
        eq(linkSuggestions.status, 'open'),
        sql`not exists (
          select 1 from links l where l.source_id = ${linkSuggestions.noteId} and (
            (l.relation_key = ${linkSuggestions.relationKey}
              and l.target_key = ${linkSuggestions.targetKey})
            or (l.relation_key in ${TYPES} and ${linkSuggestions.relationKey} in ${TYPES})
          )
        )`,
      ),
    )
    .orderBy(asc(linkSuggestions.createdAt), asc(linkSuggestions.id));
}

/** 足すか、断るか。欄に足すのは画面の側で、その人の編集として行う。 */
export async function decideSuggestion(
  db: Queryable,
  project: ProjectSummary,
  userId: string,
  noteId: string,
  suggestionId: string,
  accept: boolean,
): Promise<void> {
  await withAccess(db, project, userId, async (tx) => {
    await getNote(tx, project, noteId);
    const [decided] = await tx
      .update(linkSuggestions)
      .set({ status: accept ? 'accepted' : 'declined', decidedBy: userId })
      .where(
        and(
          eq(linkSuggestions.id, suggestionId),
          eq(linkSuggestions.noteId, noteId),
          // 2人が同時に「足す」を押しても、足すのは1人だけにする。
          eq(linkSuggestions.status, 'open'),
        ),
      )
      .returning({ id: linkSuggestions.id });
    if (!decided)
      throw new AppError('not_found', 'この提案は、ほかの人がもう決めたか、取り消されています');
    await publish(tx, { type: 'replies', noteId });
  });
}
