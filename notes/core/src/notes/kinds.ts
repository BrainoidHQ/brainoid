import type { NoteKind, NoteSummary, ProjectSummary } from '@brainoid/notes-contract';
import type { Database } from '@brainoid/shared-server';
import { and, eq } from 'drizzle-orm';
import { haltAgent } from '../ai/agents.ts';
import { publish } from '../bus.ts';
import { withAccess } from '../projects/access.ts';
import { noteNotFound } from '../projects/missing.ts';
import { notes } from '../schema.ts';
import { announceNote, indexNote } from './indexing.ts';
import { getNote, inProject } from './notes.ts';

/**
 * ノートの種類を変える。本文には触らない。
 * エージェントにしても、所有者が承認するまでは動かない。やめたら、承認も取り消す。
 */
export async function changeKind(
  db: Database,
  project: ProjectSummary,
  userId: string,
  noteId: string,
  kind: NoteKind,
): Promise<NoteSummary> {
  const isChanged = await withAccess(db, project, userId, async (tx) => {
    const [before] = await tx
      .select()
      .from(notes)
      .where(and(inProject(project), eq(notes.id, noteId)))
      .for('update');
    if (!before) throw noteNotFound();
    if (before.kind === kind) return false;
    await tx
      .update(notes)
      // 「著者:: 」の行の意味が変わるので、本文の写しを作り直す。種類を決めたら、使うと決めたということ。
      .set({ kind, indexedSeq: 0, isProvisional: false })
      .where(eq(notes.id, noteId));
    if (before.kind === 'agent') await haltAgent(tx, noteId);
    await publish(tx, { type: 'note', noteId });
    await announceNote(tx, before);
    return true;
  });
  if (isChanged) await indexNote(db, noteId);
  return getNote(db, project, noteId);
}
