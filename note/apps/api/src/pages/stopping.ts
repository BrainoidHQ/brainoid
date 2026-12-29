import type { ProjectSummary, Publication, PublicationStop } from '@brainoid/contract';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { publish } from '../bus.ts';
import type { Database, Queryable } from '../db/client.ts';
import { pages, projectMembers, projects, publicationStops, users } from '../db/schema.ts';
import { AppError, pageNotFound } from '../http/errors.ts';
import { inProject } from './pages.ts';
import { PUBLIC_ID } from './publishing.ts';

/**
 * 運営する人が、ページの一般公開を止める。権利を侵している、などの知らせを受けたときに使う。
 * できるのは公開を止めることだけで、ページの中身を読むことも、書き換えることも、公開することもできない。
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
  new AppError('not_found', 'このURLのページはありません。URLが間違っているか、もう消えています');

export async function findPublication(db: Queryable, publicId: string): Promise<Publication> {
  if (!PUBLIC_ID.test(publicId)) throw unknownUrl();
  const [found] = await db
    .select({
      projectId: pages.projectId,
      title: pages.title,
      publishedAt: pages.publishedAt,
      projectDeletedAt: projects.deletedAt,
      stop: publicationStops,
    })
    .from(pages)
    .innerJoin(projects, eq(projects.id, pages.projectId))
    .leftJoin(publicationStops, eq(publicationStops.id, pages.publicationStopId))
    .where(eq(pages.publicId, publicId));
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
    const [page] = await tx
      .select({ id: pages.id, stopId: pages.publicationStopId })
      .from(pages)
      .where(eq(pages.publicId, publicId))
      .for('update');
    if (!page) throw unknownUrl();
    // 運営する人が2人いて、同時に止めても、先の理由を残す。
    if (page.stopId) return;
    const [stop] = await tx
      .insert(publicationStops)
      .values({ publicId, reason, stoppedBy: userId })
      .returning({ id: publicationStops.id });
    await tx
      .update(pages)
      .set({ publishedAt: null, publicationStopId: stop?.id ?? null })
      .where(eq(pages.id, page.id));
    await publish(tx, { type: 'page', pageId: page.id });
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
    const [page] = await tx
      .update(pages)
      .set({ publicationStopId: null })
      .where(eq(pages.publicationStopId, stopId))
      .returning({ id: pages.id });
    if (page) await publish(tx, { type: 'page', pageId: page.id });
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
  pageId: string,
): Promise<PublicationStop | null> {
  const [found] = await db
    .select({ stop: publicationStops })
    .from(pages)
    .leftJoin(publicationStops, eq(publicationStops.id, pages.publicationStopId))
    .where(and(inProject(project), eq(pages.id, pageId)));
  if (!found) throw pageNotFound();
  return found.stop && toStop(found.stop);
}
