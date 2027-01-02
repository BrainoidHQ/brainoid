import {
  isActiveReply,
  type NoteSummary,
  noteKey,
  type ProjectSummary,
  type UndoneRun,
} from '@brainoid/notes-contract';
import { type Line, takeFacts, withoutTaken } from '@brainoid/notes-document';
import { createDocument } from '@brainoid/notes-document/server';
import type { Database, Queryable } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { active } from '../ai/runs.ts';
import { publish } from '../bus.ts';
import { holdRun, withAccess } from '../projects/access.ts';
import { agentRuns, linkSuggestions, notes, noteUpdates } from '../schema.ts';
import { clearFills } from './filling.ts';
import { indexNote } from './indexing.ts';
import { keepNotes } from './keeping.ts';
import { deleteNote, getNote, inProject, summaryColumns, toSummary } from './notes.ts';

/**
 * 「仮」のノート。エージェントが書いて、まだだれも手を付けていないもの。
 * 人が編集するか、ほかのノートからリンクすると、通常のノートになる（indexing.ts）。
 */

const LISTED = 200;

/** 新しいノートを、仮のノートとして作る。「著者:: …」と書かれた行は、欄に入れる。同じタイトルのノートがあれば、触らずにnullを返す。 */
export async function createProvisionalNote(
  db: Database,
  projectId: string,
  runId: string,
  title: string,
  lines: readonly Line[],
): Promise<string | null> {
  const found = takeFacts(lines);
  const update = createDocument(withoutTaken(lines, found), found.facts);
  const noteId = await db.transaction(async (tx) => {
    await holdRun(tx, runId);
    const [created] = await tx
      .insert(notes)
      .values({
        projectId,
        title,
        titleKey: noteKey(title),
        lastSeq: 1,
        isProvisional: true,
        createdRunId: runId,
      })
      .onConflictDoNothing()
      .returning({ id: notes.id });
    if (!created) return null;
    await tx.insert(noteUpdates).values({ noteId: created.id, seq: 1, update, runId });
    const recorded = await tx
      .update(agentRuns)
      .set({ writes: sql`array_append(${agentRuns.writes}, ${created.id}::uuid)` })
      .where(and(eq(agentRuns.id, runId), active, eq(agentRuns.stopRequested, false)))
      .returning({ id: agentRuns.id });
    // 止められたあとや、終わったとみなされたあとに、記録に載らないノートを増やさない。
    if (!recorded.length) throw new AppError('not_found', 'この処理は、すでに終了しています');
    return created.id;
  });
  if (noteId) await indexNote(db, noteId);
  return noteId;
}

export async function listProvisional(
  db: Queryable,
  project: ProjectSummary,
): Promise<NoteSummary[]> {
  const rows = await db
    .select(summaryColumns)
    .from(notes)
    .where(and(inProject(project), eq(notes.isProvisional, true)))
    .orderBy(desc(notes.updatedAt), desc(notes.id))
    .limit(LISTED);
  return rows.map(toSummary);
}

export async function keepNote(
  db: Queryable,
  project: ProjectSummary,
  userId: string,
  noteId: string,
): Promise<NoteSummary> {
  return withAccess(db, project, userId, async (tx) => {
    await getNote(tx, project, noteId);
    await keepNotes(tx, eq(notes.id, noteId));
    return getNote(tx, project, noteId);
  });
}

/** その回に作ったノートと提案と、入れた値を、まとめて取り消す。人が使い始めたノートと、直した値は残す。 */
export async function undoRun(
  db: Database,
  project: ProjectSummary,
  userId: string,
  runId: string,
): Promise<UndoneRun> {
  const [run] = await db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.id, runId), eq(agentRuns.projectId, project.id)));
  if (!run?.agentId) throw new AppError('not_found', 'この記録は見つかりません');
  if (isActiveReply(run)) {
    throw new AppError('ai_busy', 'まだ実行中です。終わってから取り消してください');
  }
  if (run.undoneAt) return { deleted: 0, kept: [] };
  // 書いた直後で、まだ反映されていない編集やリンクも、見落とさないようにする。
  for (const noteId of run.writes) await indexNote(db, noteId);
  const { undone, cleared } = await withAccess(db, project, userId, (tx) =>
    undo(tx, project, userId, run),
  );
  if (cleared) await indexNote(db, cleared);
  return undone;
}

/** 途中で外された人が、一部だけを取り消すことのないように、まとめて行う。 */
async function undo(
  tx: Queryable,
  project: ProjectSummary,
  userId: string,
  run: typeof agentRuns.$inferSelect,
): Promise<{ undone: UndoneRun; cleared: string | null }> {
  const written = run.writes.length
    ? await tx
        .select({ id: notes.id, title: notes.title, isProvisional: notes.isProvisional })
        .from(notes)
        .where(and(inArray(notes.id, run.writes), isNull(notes.deletedAt)))
        .orderBy(notes.id)
        .for('update')
    : [];
  const kept = written.filter((note) => !note.isProvisional);
  const gone = written.filter((note) => note.isProvisional);
  for (const { id } of gone) await deleteNote(tx, project, userId, id);
  let cleared: string | null = null;
  if (run.noteId && run.fills.length) {
    const [filled] = await tx
      .select({ id: notes.id })
      .from(notes)
      .where(and(eq(notes.id, run.noteId), isNull(notes.deletedAt)));
    if (filled && (await clearFills(tx, filled.id, run.fills))) cleared = filled.id;
  }
  const withdrawn = await tx
    .update(linkSuggestions)
    .set({ status: 'declined' })
    .where(and(eq(linkSuggestions.runId, run.id), eq(linkSuggestions.status, 'open')))
    .returning({ noteId: linkSuggestions.noteId });
  await tx.update(agentRuns).set({ undoneAt: new Date() }).where(eq(agentRuns.id, run.id));
  for (const noteId of new Set([run.agentId, ...withdrawn.map((one) => one.noteId)])) {
    if (noteId) await publish(tx, { type: 'replies', noteId });
  }
  return { undone: { deleted: gone.length, kept: kept.map((note) => note.title) }, cleared };
}
