import { users } from '@brainoid/account-core';
import {
  noteKey,
  type ProjectSummary,
  type Publication,
  type PublicationStop,
  slugSchema,
} from '@brainoid/notes-contract';
import type { Database, Queryable } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import { and, asc, desc, eq, isNotNull, isNull, or } from 'drizzle-orm';
import { publish } from '../bus.ts';
import { noteNotFound } from '../projects/missing.ts';
import { notes, projectMembers, projects, publicationStops, stoppedUrls } from '../schema.ts';
import { inProject } from './notes.ts';
import { findPublicNote, isPublic } from './public.ts';

/**
 * 運営する人が、ノートの一般公開を止める。権利を侵している、などの知らせを受けたときに使う。
 * できるのは公開を止めることだけで、ノートの中身を読むことも、書き換えることも、公開することもできない。
 */

const LISTED = 200;

type StopRow = typeof publicationStops.$inferSelect;
const toStop = (row: StopRow, url: PublicationStop['url']): PublicationStop => ({
  id: row.id,
  url,
  reason: row.reason,
  stoppedAt: row.createdAt.toISOString(),
  liftedAt: row.liftedAt?.toISOString() ?? null,
});
const stoppedUrl = { slug: stoppedUrls.slug, title: stoppedUrls.title };

/** 非公開のノートがあるかどうかは、運営する人にも教えない。 */
const nothingPublic = () =>
  new AppError(
    'not_found',
    'このURLで公開されているノートはありません。URLが間違っているか、所有者が公開を終了しています',
  );

/** 公開しているか、公開を止めてあるノート。 */
const isStoppable = or(
  and(isPublic, isNull(projects.deletedAt)),
  isNotNull(notes.publicationStopId),
);

/** 知らせに書いてあったURLから探す。公開を止めたあとは、止めたときのURLで見つかる。 */
export async function findPublication(
  db: Queryable,
  slug: string,
  title: string,
): Promise<Publication> {
  if (!slugSchema.safeParse(slug).success) throw nothingPublic();
  // 止めたノートの代わりに、同じURLで別のノートを公開していることもある。
  const open = await findPublicNote(db, slug, title);
  const noteId = open?.id ?? (await findStoppedNote(db, slug, title));
  if (!noteId) throw nothingPublic();
  return getPublication(db, noteId);
}

async function findStoppedNote(
  db: Queryable,
  slug: string,
  title: string,
): Promise<string | undefined> {
  const stopped = await db
    .select({ noteId: notes.id, title: stoppedUrls.title })
    .from(stoppedUrls)
    .innerJoin(notes, eq(notes.publicationStopId, stoppedUrls.stopId))
    .where(eq(stoppedUrls.slug, slug));
  return stopped.find((each) => noteKey(each.title) === noteKey(title))?.noteId;
}

async function getPublication(db: Queryable, noteId: string): Promise<Publication> {
  const [found] = await db
    .select({
      projectId: notes.projectId,
      publishedAt: notes.publishedAt,
      url: { slug: projects.slug, title: notes.title },
      stop: publicationStops,
      stoppedUrl,
    })
    .from(notes)
    .innerJoin(projects, eq(projects.id, notes.projectId))
    .leftJoin(publicationStops, eq(publicationStops.id, notes.publicationStopId))
    .leftJoin(stoppedUrls, eq(stoppedUrls.stopId, publicationStops.id))
    .where(and(eq(notes.id, noteId), isStoppable));
  if (!found) throw nothingPublic();
  return {
    noteId,
    url: found.publishedAt && found.url,
    owners: await listOwners(db, found.projectId),
    stop: found.stop && toStop(found.stop, found.stoppedUrl),
  };
}

const listOwners = (db: Queryable, projectId: string): Promise<Publication['owners']> =>
  db
    .select({ displayName: users.displayName, email: users.email })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.role, 'owner')))
    .orderBy(asc(projectMembers.joinedAt));

/** 公開を終わらせ、所有者も公開し直せないようにする。 */
export async function stopPublication(
  db: Database,
  userId: string,
  noteId: string,
  reason: string,
): Promise<Publication> {
  await db.transaction(async (tx) => {
    const [note] = await tx
      .select({ stopId: notes.publicationStopId, slug: projects.slug, title: notes.title })
      .from(notes)
      .innerJoin(projects, eq(projects.id, notes.projectId))
      .where(and(eq(notes.id, noteId), isStoppable))
      .for('update', { of: notes });
    if (!note) throw nothingPublic();
    const { stopId, slug, title } = note;
    // 運営する人が2人いて、同時に止めても、先の理由を残す。
    if (stopId) return;
    const [stop] = await tx
      .insert(publicationStops)
      .values({ reason, stoppedBy: userId })
      .returning({ id: publicationStops.id });
    if (!stop) throw new Error('停止の履歴を保存できませんでした');
    await tx.insert(stoppedUrls).values({ stopId: stop.id, noteId, slug, title });
    await tx
      .update(notes)
      .set({ publishedAt: null, publicationStopId: stop.id })
      .where(eq(notes.id, noteId));
    await publish(tx, { type: 'note', noteId });
  });
  return getPublication(db, noteId);
}

/** 止めるのをやめる。公開には戻さない。公開するかどうかは、所有者が決める。 */
export async function liftStop(db: Database, stopId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const lifted = await tx
      .update(publicationStops)
      .set({ liftedAt: new Date() })
      .where(and(eq(publicationStops.id, stopId), isNull(publicationStops.liftedAt)))
      .returning({ id: publicationStops.id });
    if (!lifted.length) throw new AppError('not_found', 'すでに停止は解除されています');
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
    .select({ stop: publicationStops, url: stoppedUrl })
    .from(publicationStops)
    .leftJoin(stoppedUrls, eq(stoppedUrls.stopId, publicationStops.id))
    .orderBy(desc(publicationStops.createdAt), desc(publicationStops.id))
    .limit(LISTED);
  return rows.map(({ stop, url }) => toStop(stop, url));
}

/** 参加者に見せる、止められた理由。止められていなければnull。 */
export async function getStop(
  db: Queryable,
  project: ProjectSummary,
  noteId: string,
): Promise<PublicationStop | null> {
  const [found] = await db
    .select({ stop: publicationStops, url: stoppedUrl })
    .from(notes)
    .leftJoin(publicationStops, eq(publicationStops.id, notes.publicationStopId))
    .leftJoin(stoppedUrls, eq(stoppedUrls.stopId, publicationStops.id))
    .where(and(inProject(project), eq(notes.id, noteId)));
  if (!found) throw noteNotFound();
  return found.stop && toStop(found.stop, found.url);
}
