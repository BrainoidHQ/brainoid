import { randomBytes } from 'node:crypto';
import {
  type NoteFacts,
  type NoteSummary,
  noteKey,
  type ProjectSummary,
  type PublicNote,
} from '@brainoid/contract';
import { formatMarkdown, hideNames, namesIn, parseMarkdown } from '@brainoid/document';
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import { publish } from '../bus.ts';
import type { Database, Queryable } from '../db/client.ts';
import { links, noteProperties, noteSnapshots, notes, projects, usernames } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { requireOwner } from '../projects/projects.ts';
import { indexNote } from './indexing.ts';
import { getNote, inProject, summaryColumns, TYPES, toSummary } from './notes.ts';

/**
 * ノートの一般公開。公開したノートは、URLを知っていれば、ログインしていない人も読める。
 *
 * 切り替えられるのは、所有者がAPIから呼んだときだけ。AIとエージェントの道具からは呼ばない。
 * 運営する人は、止めることだけができる（stopping.ts）。
 */

const LISTED = 500;
/** 当てられない長さの乱数。ノートの番号から作らないので、番号の手がかりにもならない。 */
const newPublicId = () => randomBytes(16).toString('base64url');
export const PUBLIC_ID = /^[\w-]{22}$/;

/** 前に公開したことがあれば、同じURLに戻る。直す間だけ公開をやめても、配ったURLを無駄にしない。 */
export async function publishNote(
  db: Database,
  project: ProjectSummary,
  noteId: string,
): Promise<NoteSummary> {
  requireOwner(project);
  const note = await getNote(db, project, noteId);
  if (note.isPublicationStopped) throw stopped();
  // 書いたばかりの分も、公開した時点から読めるようにする。
  await indexNote(db, noteId);
  const published = await change(
    db,
    // 確かめたあとに止められていたら、公開しない。
    and(inProject(project), eq(notes.id, noteId), isNull(notes.publicationStopId)),
    {
      publicId: sql`coalesce(${notes.publicId}, ${newPublicId()})`,
      publishedAt: sql`coalesce(${notes.publishedAt}, now())`,
      // 公開するなら、使うと決めたということ。
      provisionalRunId: null,
    },
  );
  if (!published) throw stopped();
  return getNote(db, project, noteId);
}

const stopped = () =>
  new AppError('forbidden', 'このノートの一般公開は、運営者が止めています。公開し直せません');

export async function unpublishNote(
  db: Database,
  project: ProjectSummary,
  noteId: string,
): Promise<NoteSummary> {
  requireOwner(project);
  await change(db, and(inProject(project), eq(notes.id, noteId)), { publishedAt: null });
  return getNote(db, project, noteId);
}

/** 公開の設定を変え、いま開いている人の画面にもすぐに出す。当てはまるノートがなければfalse。 */
async function change(
  db: Database,
  where: SQL | undefined,
  values: PgUpdateSetSource<typeof notes>,
): Promise<boolean> {
  return db.transaction(async (tx) => {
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

/** 公開をやめたのか、もとからないのかは、見分けられないようにする。 */
const notPublic = () =>
  new AppError(
    'not_found',
    'このノートは公開されていません。公開が終わったか、URLが間違っています',
  );

/**
 * ログインしていない人に見せる、いまのノート。本文から作ってある写しだけを読むので、軽い。
 * ノートの番号、プロジェクト、書いた人、履歴、非公開のノートがあるかどうかは、ここから外に出さない。
 */
export async function readPublicNote(db: Queryable, publicId: string): Promise<PublicNote> {
  if (!PUBLIC_ID.test(publicId)) throw notPublic();
  const latest = db
    .select({ markdown: noteSnapshots.markdown })
    .from(noteSnapshots)
    .where(eq(noteSnapshots.noteId, notes.id))
    .orderBy(desc(noteSnapshots.seq))
    .limit(1)
    .as('latest');
  const [note] = await db
    .select({ id: notes.id, title: notes.title, markdown: latest.markdown })
    .from(notes)
    .innerJoin(projects, and(eq(projects.id, notes.projectId), isNull(projects.deletedAt)))
    .leftJoinLateral(latest, sql`true`)
    .where(
      and(eq(notes.publicId, publicId), isNotNull(notes.publishedAt), isNull(notes.deletedAt)),
    );
  if (!note) throw notPublic();
  const written = {
    lines: parseMarkdown(note.markdown ?? ''),
    facts: await readFacts(db, note.id),
  };
  const people = await findPeople(db, namesIn(written));
  const { lines, facts } = hideNames(written, (name) => people.has(noteKey(name)));
  return {
    title: note.title,
    facts,
    markdown: formatMarkdown(lines),
    links: await findPublicLinks(db, note.id),
  };
}

async function readFacts(db: Queryable, noteId: string): Promise<NoteFacts> {
  const [type] = await db
    .select({ title: links.targetTitle })
    .from(links)
    .where(and(eq(links.sourceId, noteId), sql`${links.relationKey} in ${TYPES}`));
  const properties = await db
    .select({ name: noteProperties.name, values: noteProperties.values })
    .from(noteProperties)
    .where(eq(noteProperties.noteId, noteId))
    .orderBy(asc(noteProperties.position));
  return { type: type?.title ?? null, properties };
}

/**
 * 渡した名前のうち、このサービスの、だれかのユーザー名。いまの参加者だけに絞ると、
 * 抜けた人や退会した人の名前が、いなくなったとたんに表に出てしまう。
 */
async function findPeople(db: Queryable, names: readonly string[]): Promise<Set<string>> {
  const keys = [...new Set(names.map(noteKey))];
  if (!keys.length) return new Set();
  const rows = await db
    .select({ key: usernames.nameKey })
    .from(usernames)
    .where(inArray(usernames.nameKey, keys));
  return new Set(rows.map(({ key }) => key));
}

/** 行き先も公開しているリンク。ほかのリンクの行き先は、あるともないとも伝えない。 */
async function findPublicLinks(db: Queryable, noteId: string): Promise<PublicNote['links']> {
  const { rows } = await db.execute<{ title: string; public_id: string }>(sql`
    select distinct on (p.id) l.target_title as title, p.public_id
    from links l
    join notes p on p.project_id = l.project_id and p.title_key = l.target_key
      and p.deleted_at is null and p.published_at is not null
    where l.source_id = ${noteId}
  `);
  return rows.map((row) => ({ title: row.title, publicId: row.public_id }));
}
