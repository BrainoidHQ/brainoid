import type { NoteSummary, ProjectSummary } from '@brainoid/notes-contract';
import type { Database, Queryable } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import { and, desc, eq, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import { publish } from '../bus.ts';
import { withAccess } from '../projects/access.ts';
import { requireOwner } from '../projects/projects.ts';
import { notes } from '../schema.ts';
import { indexNote } from './indexing.ts';
import { getNote, inProject, summaryColumns, toSummary } from './notes.ts';

/**
 * ノートの一般公開の切り替え。公開したノートは、ログインしていない人も、同じURLで読める（public.ts）。
 * プロジェクトの名前と、公開中のノートの一覧も見えるようになる。
 *
 * 切り替えられるのは、所有者がAPIから呼んだときだけ。AIとエージェントの道具からは呼ばない。
 * 運営する人は、止めることだけができる（stopping.ts）。
 */

const LISTED = 500;

export async function publishNote(
  db: Database,
  project: ProjectSummary,
  userId: string,
  noteId: string,
): Promise<NoteSummary> {
  requireOwner(project);
  const note = await getNote(db, project, noteId);
  if (note.isPublicationStopped) throw stopped();
  // 書いたばかりの分も、公開した時点から読めるようにする。
  await indexNote(db, noteId);
  const published = await change(
    db,
    project,
    userId,
    // 確かめたあとに止められていたら、公開しない。
    and(inProject(project), eq(notes.id, noteId), isNull(notes.publicationStopId)),
    {
      publishedAt: sql`coalesce(${notes.publishedAt}, now())`,
      // 公開するなら、使うと決めたということ。
      isProvisional: false,
    },
  );
  if (!published) throw stopped();
  return getNote(db, project, noteId);
}

const stopped = () =>
  new AppError('forbidden', 'このノートの一般公開は、運営者が停止しています。再公開はできません');

export async function unpublishNote(
  db: Database,
  project: ProjectSummary,
  userId: string,
  noteId: string,
): Promise<NoteSummary> {
  requireOwner(project);
  await change(db, project, userId, and(inProject(project), eq(notes.id, noteId)), {
    publishedAt: null,
  });
  return getNote(db, project, noteId);
}

/** 公開の設定を変え、いま開いている人の画面にもすぐに出す。当てはまるノートがなければfalse。 */
async function change(
  db: Database,
  project: ProjectSummary,
  userId: string,
  where: SQL | undefined,
  values: PgUpdateSetSource<typeof notes>,
): Promise<boolean> {
  return withAccess(db, project, userId, async (tx, current) => {
    requireOwner(current);
    const [note] = await tx.update(notes).set(values).where(where).returning({ id: notes.id });
    if (note) await publish(tx, { type: 'note', noteId: note.id });
    return Boolean(note);
  });
}

/** 一般公開しているノート。公開したのが新しい順。運営する人が止めたノートも、所有者が気づけるように、先に並べる。 */
export async function listPublished(
  db: Queryable,
  project: ProjectSummary,
): Promise<NoteSummary[]> {
  const rows = await db
    .select(summaryColumns)
    .from(notes)
    .where(
      and(inProject(project), or(isNotNull(notes.publishedAt), isNotNull(notes.publicationStopId))),
    )
    .orderBy(sql`${notes.publishedAt} desc nulls first`, desc(notes.id))
    .limit(LISTED);
  return rows.map(toSummary);
}

export async function isPublished(db: Queryable, noteId: string): Promise<boolean> {
  return (await db.$count(notes, and(eq(notes.id, noteId), isNotNull(notes.publishedAt)))) > 0;
}
