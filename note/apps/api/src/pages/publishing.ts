import { randomBytes } from 'node:crypto';
import {
  type PageFacts,
  type PageSummary,
  type ProjectSummary,
  type PublicPage,
  pageKey,
} from '@brainoid/contract';
import { formatMarkdown, hideNames, namesIn, parseMarkdown } from '@brainoid/document';
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { publish } from '../bus.ts';
import type { Database, Queryable } from '../db/client.ts';
import { links, pageProperties, pageSnapshots, pages, projects, usernames } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { requireOwner } from '../projects/projects.ts';
import { indexPage } from './indexing.ts';
import { getPage, inProject, summaryColumns, TYPES, toSummary } from './pages.ts';

/**
 * ページの一般公開。公開したページは、URLを知っていれば、ログインしていない人も読める。
 *
 * 切り替えられるのは、所有者がAPIから呼んだときだけ。AIとエージェントの道具からは呼ばない。
 */

const LISTED = 500;
/** 当てられない長さの乱数。ページの番号から作らないので、番号の手がかりにもならない。 */
const newPublicId = () => randomBytes(16).toString('base64url');
const PUBLIC_ID = /^[\w-]{22}$/;

/** 前に公開したことがあれば、同じURLに戻る。直す間だけ公開をやめても、配ったURLを無駄にしない。 */
export async function publishPage(
  db: Database,
  project: ProjectSummary,
  pageId: string,
): Promise<PageSummary> {
  requireOwner(project);
  await getPage(db, project, pageId);
  // 書いたばかりの分も、公開した時点から読めるようにする。
  await indexPage(db, pageId);
  return change(db, project, pageId, {
    publicId: sql`coalesce(${pages.publicId}, ${newPublicId()})`,
    publishedAt: sql`coalesce(${pages.publishedAt}, now())`,
    // 公開するなら、使うと決めたということ。
    provisionalRunId: null,
  });
}

export async function unpublishPage(
  db: Database,
  project: ProjectSummary,
  pageId: string,
): Promise<PageSummary> {
  requireOwner(project);
  return change(db, project, pageId, { publishedAt: null });
}

async function change(
  db: Database,
  project: ProjectSummary,
  pageId: string,
  values: Parameters<ReturnType<typeof db.update<typeof pages>>['set']>[0],
): Promise<PageSummary> {
  await db.transaction(async (tx) => {
    await tx
      .update(pages)
      .set(values)
      .where(and(inProject(project), eq(pages.id, pageId)));
    // いま開いている人の画面にも、公開中かどうかをすぐに出す。
    await publish(tx, { type: 'page', pageId });
  });
  return getPage(db, project, pageId);
}

/** 一般公開しているページ。公開したのが新しい順。 */
export async function listPublished(
  db: Queryable,
  project: ProjectSummary,
): Promise<PageSummary[]> {
  const rows = await db
    .select(summaryColumns)
    .from(pages)
    .where(and(inProject(project), isNotNull(pages.publishedAt)))
    .orderBy(desc(pages.publishedAt), desc(pages.id))
    .limit(LISTED);
  return rows.map(toSummary);
}

export async function isPublished(db: Queryable, pageId: string): Promise<boolean> {
  return (await db.$count(pages, and(eq(pages.id, pageId), isNotNull(pages.publishedAt)))) > 0;
}

/** 公開をやめたのか、もとからないのかは、見分けられないようにする。 */
const notPublic = () =>
  new AppError(
    'not_found',
    'このページは公開されていません。公開が終わったか、URLが間違っています',
  );

/**
 * ログインしていない人に見せる、いまのページ。本文から作ってある写しだけを読むので、軽い。
 * ページの番号、プロジェクト、書いた人、履歴、非公開のページがあるかどうかは、ここから外に出さない。
 */
export async function readPublicPage(db: Queryable, publicId: string): Promise<PublicPage> {
  if (!PUBLIC_ID.test(publicId)) throw notPublic();
  const latest = db
    .select({ markdown: pageSnapshots.markdown })
    .from(pageSnapshots)
    .where(eq(pageSnapshots.pageId, pages.id))
    .orderBy(desc(pageSnapshots.seq))
    .limit(1)
    .as('latest');
  const [page] = await db
    .select({ id: pages.id, title: pages.title, markdown: latest.markdown })
    .from(pages)
    .innerJoin(projects, and(eq(projects.id, pages.projectId), isNull(projects.deletedAt)))
    .leftJoinLateral(latest, sql`true`)
    .where(
      and(eq(pages.publicId, publicId), isNotNull(pages.publishedAt), isNull(pages.deletedAt)),
    );
  if (!page) throw notPublic();
  const written = {
    lines: parseMarkdown(page.markdown ?? ''),
    facts: await readFacts(db, page.id),
  };
  const people = await findPeople(db, namesIn(written));
  const { lines, facts } = hideNames(written, (name) => people.has(pageKey(name)));
  return {
    title: page.title,
    facts,
    markdown: formatMarkdown(lines),
    links: await findPublicLinks(db, page.id),
  };
}

async function readFacts(db: Queryable, pageId: string): Promise<PageFacts> {
  const [type] = await db
    .select({ title: links.targetTitle })
    .from(links)
    .where(and(eq(links.sourceId, pageId), sql`${links.relationKey} in ${TYPES}`));
  const properties = await db
    .select({ name: pageProperties.name, values: pageProperties.values })
    .from(pageProperties)
    .where(eq(pageProperties.pageId, pageId))
    .orderBy(asc(pageProperties.position));
  return { type: type?.title ?? null, properties };
}

/**
 * 渡した名前のうち、このサービスの、だれかのユーザー名。いまの参加者だけに絞ると、
 * 抜けた人や退会した人の名前が、いなくなったとたんに表に出てしまう。
 */
async function findPeople(db: Queryable, names: readonly string[]): Promise<Set<string>> {
  const keys = [...new Set(names.map(pageKey))];
  if (!keys.length) return new Set();
  const rows = await db
    .select({ key: usernames.nameKey })
    .from(usernames)
    .where(inArray(usernames.nameKey, keys));
  return new Set(rows.map(({ key }) => key));
}

/** 行き先も公開しているリンク。ほかのリンクの行き先は、あるともないとも伝えない。 */
async function findPublicLinks(db: Queryable, pageId: string): Promise<PublicPage['links']> {
  const { rows } = await db.execute<{ title: string; public_id: string }>(sql`
    select distinct on (p.id) l.target_title as title, p.public_id
    from links l
    join pages p on p.project_id = l.project_id and p.title_key = l.target_key
      and p.deleted_at is null and p.published_at is not null
    where l.source_id = ${pageId}
  `);
  return rows.map((row) => ({ title: row.title, publicId: row.public_id }));
}
