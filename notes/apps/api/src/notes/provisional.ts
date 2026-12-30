import {
  isActiveReply,
  type NoteOrigin,
  type NoteSummary,
  noteKey,
  type ProjectSummary,
  type UndoneRun,
} from '@brainoid/contract';
import { type Line, takeFacts, withoutTaken } from '@brainoid/document';
import { createDocument } from '@brainoid/document/server';
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { active } from '../ai/runs.ts';
import { publish } from '../bus.ts';
import type { Database, Queryable } from '../db/client.ts';
import { agentRuns, linkSuggestions, notes, noteUpdates } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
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
    const [created] = await tx
      .insert(notes)
      .values({
        projectId,
        title,
        titleKey: noteKey(title),
        lastSeq: 1,
        provisionalRunId: runId,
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
    if (!recorded.length) throw new AppError('not_found', 'この仕事は、もう終わっています');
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
    .where(and(inProject(project), isNotNull(notes.provisionalRunId)))
    .orderBy(desc(notes.updatedAt), desc(notes.id))
    .limit(LISTED);
  return rows.map(toSummary);
}

export async function keepNote(
  db: Queryable,
  project: ProjectSummary,
  noteId: string,
): Promise<NoteSummary> {
  await getNote(db, project, noteId);
  await keepNotes(db, eq(notes.id, noteId));
  return getNote(db, project, noteId);
}

/** 仮のノートを、どのエージェントが書いたか。 */
export async function getOrigin(
  db: Queryable,
  project: ProjectSummary,
  noteId: string,
): Promise<NoteOrigin | null> {
  const { rows } = await db.execute<{ agent: string | null; created_at: Date }>(sql`
    select agent.title as agent, p.created_at
    from notes p
    left join agent_runs r on r.id = p.provisional_run_id
    left join notes agent on agent.id = r.agent_id and agent.deleted_at is null
    where p.id = ${noteId} and p.project_id = ${project.id} and p.deleted_at is null
      and p.provisional_run_id is not null
  `);
  const [row] = rows;
  return row ? { agent: row.agent, createdAt: new Date(row.created_at).toISOString() } : null;
}

/** その回に作ったノートと提案と、入れた値を、まとめて取り消す。人が使い始めたノートと、直した値は残す。 */
export async function undoRun(
  db: Database,
  project: ProjectSummary,
  runId: string,
): Promise<UndoneRun> {
  const [run] = await db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.id, runId), eq(agentRuns.projectId, project.id)));
  if (!run?.agentId) throw new AppError('not_found', 'この記録は見つかりません');
  if (isActiveReply(run)) {
    throw new AppError('ai_busy', 'まだ実行中です。終わってから、取り消してください');
  }
  // 書いた直後で、まだ反映されていない編集やリンクも、見落とさないようにする。
  for (const noteId of run.writes) await indexNote(db, noteId);
  const written = run.writes.length
    ? await db
        .select({ id: notes.id, title: notes.title, provisionalRunId: notes.provisionalRunId })
        .from(notes)
        .where(and(inArray(notes.id, run.writes), isNull(notes.deletedAt)))
    : [];
  const kept = written.filter((note) => note.provisionalRunId === null);
  const gone = written.filter((note) => note.provisionalRunId !== null);
  for (const { id } of gone) await deleteNote(db, project, id);
  if (run.noteId && run.fills.length) {
    const [filled] = await db
      .select({ id: notes.id })
      .from(notes)
      .where(and(eq(notes.id, run.noteId), isNull(notes.deletedAt)));
    if (filled) await clearFills(db, filled.id, run.fills);
  }
  const withdrawn = await db
    .update(linkSuggestions)
    .set({ status: 'declined' })
    .where(and(eq(linkSuggestions.runId, runId), eq(linkSuggestions.status, 'open')))
    .returning({ noteId: linkSuggestions.noteId });
  await db.update(agentRuns).set({ undoneAt: new Date() }).where(eq(agentRuns.id, runId));
  for (const noteId of new Set([run.agentId, ...withdrawn.map((one) => one.noteId)])) {
    await publish(db, { type: 'replies', noteId });
  }
  return { deleted: gone.length, kept: kept.map((note) => note.title) };
}
