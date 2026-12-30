import type { ProjectSummary, Publication, PublicationStop } from '@brainoid/contract';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { publish } from '../bus.ts';
import type { Database, Queryable } from '../db/client.ts';
import { notes, projectMembers, projects, publicationStops, users } from '../db/schema.ts';
import { AppError, noteNotFound } from '../http/errors.ts';
import { inProject } from './notes.ts';
import { PUBLIC_ID } from './publishing.ts';

/**
 * 運営する人が、ノートの一般公開を止める。権利を侵している、などの知らせを受けたときに使う。
 * できるのは公開を止めることだけで、ノートの中身を読むことも、書き換えることも、公開することもできない。
 */

const LISTED = 200;

const toStop = (row: typeof publicationStops.$inferSelect): PublicationStop => ({
  id: row.id,
  publicId: row.publicId,
  reason: row.reason,
  stoppedAt: row.createdAt.toISOString(),
  liftedAt: row.liftedAt?.toISOString() ?? null,
});

const unknownUrl = () =>
  new AppError('not_found', 'このURLのノートはありません。URLが間違っているか、もう消えています');

export async function findPublication(db: Queryable, publicId: string): Promise<Publication> {
  if (!PUBLIC_ID.test(publicId)) throw unknownUrl();
  const [found] = await db
    .select({
      projectId: notes.projectId,
      title: notes.title,
      publishedAt: notes.publishedAt,
      projectDeletedAt: projects.deletedAt,
      stop: publicationStops,
    })
    .from(notes)
    .innerJoin(projects, eq(projects.id, notes.projectId))
    .leftJoin(publicationStops, eq(publicationStops.id, notes.publicationStopId))
    .where(eq(notes.publicId, publicId));
  if (!found) throw unknownUrl();
  const isPublic = found.publishedAt !== null && found.projectDeletedAt === null;
  return {
    publicId,
    title: isPublic ? found.title : null,
    owners: isPublic || found.stop ? await listOwners(db, found.projectId) : [],
    stop: found.stop && toStop(found.stop),
  };
}

const listOwners = (db: Queryable, projectId: string): Promise<Publication['owners']> =>
  db
    .select({ displayName: users.displayName, email: users.email })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.role, 'owner')))
    .orderBy(asc(projectMembers.joinedAt));

/** 公開を終わらせ、所有者も公開し直せないようにする。所有者が先に公開をやめていても、止められる。 */
export async function stopPublication(
  db: Database,
  userId: string,
  publicId: string,
  reason: string,
): Promise<Publication> {
  if (!PUBLIC_ID.test(publicId)) throw unknownUrl();
  await db.transaction(async (tx) => {
    const [note] = await tx
      .select({ id: notes.id, stopId: notes.publicationStopId })
      .from(notes)
      .where(eq(notes.publicId, publicId))
      .for('update');
    if (!note) throw unknownUrl();
    // 運営する人が2人いて、同時に止めても、先の理由を残す。
    if (note.stopId) return;
    const [stop] = await tx
      .insert(publicationStops)
      .values({ publicId, reason, stoppedBy: userId })
      .returning({ id: publicationStops.id });
    await tx
      .update(notes)
      .set({ publishedAt: null, publicationStopId: stop?.id ?? null })
      .where(eq(notes.id, note.id));
    await publish(tx, { type: 'note', noteId: note.id });
  });
  return findPublication(db, publicId);
}

/** 止めるのをやめる。公開には戻さない。公開するかどうかは、所有者が決める。 */
export async function liftStop(db: Database, stopId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const lifted = await tx
      .update(publicationStops)
      .set({ liftedAt: new Date() })
      .where(and(eq(publicationStops.id, stopId), isNull(publicationStops.liftedAt)))
      .returning({ id: publicationStops.id });
    if (!lifted.length) throw new AppError('not_found', 'もう、止めるのをやめています');
    const [note] = await tx
      .update(notes)
      .set({ publicationStopId: null })
      .where(eq(notes.publicationStopId, stopId))
      .returning({ id: notes.id });
    if (note) await publish(tx, { type: 'note', noteId: note.id });
  });
}

/** 止めた記録。やめたものも残す。新しい順。 */
export async function listStops(db: Queryable): Promise<PublicationStop[]> {
  const rows = await db
    .select()
    .from(publicationStops)
    .orderBy(desc(publicationStops.createdAt), desc(publicationStops.id))
    .limit(LISTED);
  return rows.map(toStop);
}

/** 参加者に見せる、止められた理由。止められていなければnull。 */
export async function getStop(
  db: Queryable,
  project: ProjectSummary,
  noteId: string,
): Promise<PublicationStop | null> {
  const [found] = await db
    .select({ stop: publicationStops })
    .from(notes)
    .leftJoin(publicationStops, eq(publicationStops.id, notes.publicationStopId))
    .where(and(inProject(project), eq(notes.id, noteId)));
  if (!found) throw noteNotFound();
  return found.stop && toStop(found.stop);
}
