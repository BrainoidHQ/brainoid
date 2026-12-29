import {
  type DeletedPage,
  isTypeRelation,
  type PageKind,
  type PageList,
  type PageSummary,
  PROJECT_RETENTION_DAYS,
  type ProjectSummary,
  pageKey,
  TYPE_RELATIONS,
} from '@brainoid/contract';
import { $renameReferences } from '@brainoid/document/server';
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { publish } from '../bus.ts';
import { type Database, isUniqueViolation, type Queryable } from '../db/client.ts';
import { pageAliases, pageSearch, pages } from '../db/schema.ts';
import { AppError, pageNotFound } from '../http/errors.ts';
import { addWork } from '../limits/work.ts';
import { log } from '../log.ts';
import { findCovers } from './covers.ts';
import { editPage } from './edit.ts';
import { announcePage, saveSearch } from './indexing.ts';

const PAGE_SIZE = 100;
const SUGGESTIONS = 12;
const DAY = 24 * 60 * 60 * 1000;
/** 改名した人を待たせて、リンクを書き換える量。 */
const REWRITE_MAX = 20;
const REWRITE_BATCH = 5;
const REWRITE_LIMIT_MS = 3_000;
const TITLE_CONSTRAINT = 'pages_title_key_idx';
/** プロパティの名前に使えるタイトル。isRelationNameと同じ決まり。 */
const RELATION_NAME = '^[^\\s:：\\[\\]]([^:：\\[\\]]{0,39}[^\\s:：\\[\\]])?$';

export const summaryColumns = {
  id: pages.id,
  title: pages.title,
  kind: pages.kind,
  excerpt: pages.excerpt,
  updatedAt: pages.updatedAt,
  isProvisional: sql<boolean>`${pages.provisionalRunId} is not null`,
  publicId: sql<
    string | null
  >`case when ${pages.publishedAt} is not null then ${pages.publicId} end`,
  isPublicationStopped: sql<boolean>`${pages.publicationStopId} is not null`,
};
export type SummaryRow = Omit<PageSummary, 'updatedAt'> & { updatedAt: Date };
export const toSummary = (row: SummaryRow): PageSummary => ({
  ...row,
  updatedAt: row.updatedAt.toISOString(),
});

export const inProject = (project: ProjectSummary) =>
  and(eq(pages.projectId, project.id), isNull(pages.deletedAt));

export const list = (values: readonly string[]) =>
  sql`(${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )})`;
export const TYPES = list(TYPE_RELATIONS);

/** likeの記号として読まれる文字を、ただの文字にする。 */
export const contains = (key: string) => `%${key.replace(/[\\%_]/g, '\\$&')}%`;

/** 新しく書かれた順。エージェントが書いた仮のページは、人のページを埋もれさせないように、別に見せる。 */
export async function listPages(
  db: Queryable,
  project: ProjectSummary,
  after: PageCursor | null,
): Promise<PageList> {
  const rows = await db
    // 時刻はデータベースの細かさのまま渡す。丸めると、続きを読むときに抜けや重なりが出る。
    .select({ ...summaryColumns, exactTime: sql<string>`${pages.updatedAt}::text` })
    .from(pages)
    .where(
      and(
        inProject(project),
        isNull(pages.provisionalRunId),
        after
          ? sql`(${pages.updatedAt}, ${pages.id}) < (${after.time}::timestamptz, ${after.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(pages.updatedAt), desc(pages.id))
    .limit(PAGE_SIZE + 1);
  const shown = rows.slice(0, PAGE_SIZE);
  const last = shown.at(-1);
  const covers = await findCovers(
    db,
    shown.map((row) => row.id),
  );
  return {
    pages: shown.map(({ exactTime: _, ...row }) => ({
      ...toSummary(row),
      cover: covers.get(row.id) ?? null,
    })),
    next: rows.length > PAGE_SIZE && last ? `${last.exactTime}/${last.id}` : null,
    provisional: await countProvisional(db, project),
  };
}

/** 最近書かれたページのタイトルと、すべてのページの数。AIが書いた仮のページは入らない。 */
export async function listTitles(
  db: Queryable,
  project: ProjectSummary,
  limit: number,
): Promise<{ titles: string[]; total: number }> {
  const isListed = and(inProject(project), isNull(pages.provisionalRunId));
  const rows = await db
    .select({ title: pages.title })
    .from(pages)
    .where(isListed)
    .orderBy(desc(pages.updatedAt), desc(pages.id))
    .limit(limit);
  return { titles: rows.map(({ title }) => title), total: await db.$count(pages, isListed) };
}

const countProvisional = (db: Queryable, project: ProjectSummary) =>
  db.$count(pages, and(inProject(project), isNotNull(pages.provisionalRunId)));

const cursorSchema = z
  .string()
  .regex(/^\d{4}-[\d :.+-]+\/[0-9a-f-]{36}$/)
  .transform((value) => {
    const [time = '', id = ''] = value.split('/');
    return { time, id };
  });
export type PageCursor = z.infer<typeof cursorSchema>;

export function readCursor(value: string | undefined): PageCursor | null {
  if (!value) return null;
  const result = cursorSchema.safeParse(value);
  if (!result.success) throw new AppError('bad_request', '続きの場所を読み取れません');
  return result.data;
}

/**
 * リンクを書いている途中の候補。まだページがなくても、どこかに書かれたリンクなら候補にする。
 * 著者の欄に書いているなら、著者として使われた名前と、著者に入ると決めたクラスのページを、
 * 型の欄ならクラスを、先に出す。
 */
export async function suggestTitles(
  db: Queryable,
  project: ProjectSummary,
  query: string,
  relation: string,
  isOnlyFitting = false,
): Promise<string[]> {
  const key = pageKey(query);
  const pattern = contains(key);
  const relationKey = pageKey(relation);
  const { rows } = await db.execute<{ title: string }>(sql`
    with candidate as (
      select id, title, title_key as key, kind::text, updated_at,
        provisional_run_id is not null as is_provisional
      from pages
      where project_id = ${project.id} and deleted_at is null and title_key like ${pattern}
      union all
      select null, min(target_title), target_key, 'page', null, false
      from links l
      where project_id = ${project.id} and target_key like ${pattern}
        and not exists (
          select 1 from pages p
          where p.project_id = l.project_id and p.title_key = l.target_key and p.deleted_at is null
        )
        and exists (select 1 from pages p where p.id = l.source_id and p.deleted_at is null)
      group by target_key
    ), fitting as (
      select *, ${isTypeRelation(relation)} and c.kind = 'class' as is_class,
        ${relationKey} <> '' and (exists (
          select 1 from links l
          where l.project_id = ${project.id} and l.relation_key = ${relationKey}
            and l.relation_key <> '' and l.target_key = c.key and not l.is_definition
        ) or exists (
          select 1 from links definition
          join links typed on typed.project_id = definition.project_id
            and typed.target_key = definition.target_key and typed.relation_key in ${TYPES}
          where definition.project_id = ${project.id} and definition.relation_key = ${relationKey}
            and definition.relation_key <> '' and definition.is_definition and typed.source_id = c.id
        )) as is_related
      from candidate c
    )
    select title from fitting
    where is_class or is_related or not ${isOnlyFitting}
    order by is_class desc, is_related desc, is_provisional, starts_with(key, ${key}) desc, updated_at desc nulls last, key
    limit ${SUGGESTIONS}
  `);
  return rows.map((row) => row.title);
}

/** 今そのタイトルを名乗っているページ。 */
async function findByCurrentTitle(
  db: Queryable,
  project: ProjectSummary,
  title: string,
): Promise<PageSummary | null> {
  const [page] = await db
    .select(summaryColumns)
    .from(pages)
    .where(and(inProject(project), eq(pages.titleKey, pageKey(title))));
  return page ? toSummary(page) : null;
}

/** タイトルから探す。改名する前の名前でも見つかる。 */
export async function findPageByTitle(
  db: Queryable,
  project: ProjectSummary,
  title: string,
): Promise<PageSummary | null> {
  const page = await findByCurrentTitle(db, project, title);
  if (page) return page;
  const [renamed] = await db
    .select(summaryColumns)
    .from(pageAliases)
    .innerJoin(pages, and(eq(pages.id, pageAliases.pageId), isNull(pages.deletedAt)))
    .where(and(eq(pageAliases.projectId, project.id), eq(pageAliases.aliasKey, pageKey(title))));
  return renamed ? toSummary(renamed) : null;
}

export async function getPage(
  db: Queryable,
  project: ProjectSummary,
  pageId: string,
): Promise<PageSummary> {
  const [page] = await db
    .select(summaryColumns)
    .from(pages)
    .where(and(inProject(project), eq(pages.id, pageId)));
  if (!page) throw pageNotFound();
  return toSummary(page);
}

/** 渡したタイトルのうち、開くと何かがあるもの。本文か、そこを指しているほかのページ。 */
export async function existingTitles(
  db: Queryable,
  project: ProjectSummary,
  titles: readonly string[],
  from: string | null,
): Promise<string[]> {
  const keys = [...new Set(titles.map(pageKey))];
  if (!keys.length) return [];
  const { rows } = await db.execute<{ key: string }>(sql`
    select asked.key from unnest(array[${sql.join(
      keys.map((key) => sql`${key}`),
      sql`, `,
    )}]::text[]) as asked(key)
    where exists (
      select 1 from pages p
      where p.project_id = ${project.id} and p.title_key = asked.key and p.deleted_at is null
    ) or exists (
      select 1 from page_aliases a join pages p on p.id = a.page_id and p.deleted_at is null
      where a.project_id = ${project.id} and a.alias_key = asked.key
    ) or exists (
      select 1 from links l join pages p on p.id = l.source_id and p.deleted_at is null
      where l.project_id = ${project.id} and l.target_key = asked.key
        and l.source_id is distinct from ${from}::uuid
    )
  `);
  const found = new Set(rows.map((row) => row.key));
  return titles.filter((title) => found.has(pageKey(title)));
}

/**
 * 同じタイトルのページがすでにあれば、それを返す。2人が同時に作っても1つになる。
 * 改名して空いた名前なら、新しいページを作る。
 */
export async function createPage(
  db: Queryable,
  project: ProjectSummary,
  title: string,
  kind: PageKind = 'page',
): Promise<PageSummary> {
  const existing = await findByCurrentTitle(db, project, title);
  if (existing) return existing;
  const [created] = await db
    .insert(pages)
    .values({ projectId: project.id, title, titleKey: pageKey(title), kind, hasOldFacts: false })
    .onConflictDoNothing()
    .returning(summaryColumns);
  if (created) {
    await saveSearch(db, { ...created, projectId: project.id }, 0, '');
    return toSummary(created);
  }
  const winner = await findByCurrentTitle(db, project, title);
  if (!winner) throw new Error('ページを作れませんでした');
  return winner;
}

/** タイトルを変え、このページへのリンクも書き換える。 */
export async function renamePage(
  db: Database,
  project: ProjectSummary,
  pageId: string,
  title: string,
): Promise<PageSummary> {
  const key = pageKey(title);
  const page = await db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(pages)
      .where(and(inProject(project), eq(pages.id, pageId)))
      .for('update');
    if (!before) throw pageNotFound();
    const [after] = await tx
      .update(pages)
      // 名前を付け直したら、使うと決めたということ。
      .set({ title, titleKey: key, provisionalRunId: null })
      .where(eq(pages.id, pageId))
      .returning(summaryColumns)
      .catch((error: unknown) => {
        if (!isUniqueViolation(error, TITLE_CONSTRAINT)) throw error;
        throw new AppError('title_taken', `「${title}」というページが、すでにあります`);
      });
    const [search] = await tx.select().from(pageSearch).where(eq(pageSearch.pageId, pageId));
    if (search) await saveSearch(tx, { ...before, title }, search.seq, search.body);
    if (before.titleKey !== key) {
      await tx
        .insert(pageAliases)
        .values({ projectId: project.id, aliasKey: before.titleKey, pageId })
        .onConflictDoUpdate({
          target: [pageAliases.projectId, pageAliases.aliasKey],
          set: { pageId },
        });
    }
    await publish(tx, { type: 'page', pageId });
    await announcePage(tx, before);
    return toSummary(after as SummaryRow);
  });
  // 待たせない分だけ、ここで書き換える。残りは、同期サーバーが続ける。
  const deadline = Date.now() + REWRITE_LIMIT_MS;
  for (let done = 0; done < REWRITE_MAX && Date.now() < deadline; done += REWRITE_BATCH) {
    if ((await rewriteOldLinks(db, REWRITE_BATCH)) < REWRITE_BATCH) return page;
  }
  addWork(await workLeft(db, project, pageId));
  return page;
}

/** まだ書き換えていないリンクを、書き換えるのにかかる時間の目安（ミリ秒）。同期サーバーが、改名した人の代わりに働く。 */
async function workLeft(db: Queryable, project: ProjectSummary, pageId: string): Promise<number> {
  const { rows } = await db.execute<{ count: string; kb: string }>(sql`
    select count(*) as count, coalesce(sum(latest.bytes), 0) / 1024 as kb
    from (
      select distinct l.source_id from page_aliases a
      join links l on l.project_id = a.project_id and l.target_key = a.alias_key
      where a.project_id = ${project.id} and a.page_id = ${pageId}
        and not exists (
          select 1 from pages newer
          where newer.project_id = a.project_id and newer.title_key = a.alias_key
            and newer.deleted_at is null
        )
    ) linking
    left join lateral (
      select octet_length(state) as bytes from page_snapshots
      where page_id = linking.source_id order by seq desc limit 1
    ) latest on true
  `);
  const { count = 0, kb = 0 } = rows[0] ?? {};
  return Number(count) * 10 + Number(kb) * 2;
}

/**
 * 前の名前で書かれたリンクとプロパティの名前を、今の名前に書き換える。書き換えた数を返す。
 * 前の名前は別名として残っているので、終わるまでの間も、リンクの行き先は変わらない。
 */
export async function rewriteOldLinks(db: Database, limit: number): Promise<number> {
  const { rows: old } = await db.execute<{ page_id: string; old_key: string; title: string }>(sql`
    select l.source_id as page_id, a.alias_key as old_key, p.title
    from page_aliases a
    join pages p on p.id = a.page_id and p.deleted_at is null
    cross join lateral (
      select source_id from links
      where project_id = a.project_id and target_key = a.alias_key
      union
      select source_id from links
      where project_id = a.project_id and relation_key = a.alias_key and relation_key <> ''
        and relation_key not in ${TYPES} and p.title ~ ${RELATION_NAME} and p.title_key not in ${TYPES}
    ) l
    join pages source on source.id = l.source_id and source.deleted_at is null
    -- 空いた名前で新しいページが作られていたら、リンクはそちらを指している。
    where not exists (
      select 1 from pages newer
      where newer.project_id = a.project_id and newer.title_key = a.alias_key
        and newer.deleted_at is null
    )
    limit ${limit}
  `);
  for (const { page_id: pageId, old_key: oldKey, title } of old) {
    try {
      await editPage(
        db,
        pageId,
        null,
        () => $renameReferences(oldKey, title),
        (facts) => facts.rename(oldKey, title),
      );
    } catch (err) {
      log.error({ err, pageId }, '改名したリンクを書き換えられませんでした');
    }
  }
  return old.length;
}

export async function deletePage(
  db: Database,
  project: ProjectSummary,
  pageId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const deleted = await tx
      .update(pages)
      // 参加者ならだれでも元に戻せる。戻しただけで、また公開されないようにする。
      .set({ deletedAt: new Date(), publishedAt: null })
      .where(and(inProject(project), eq(pages.id, pageId)))
      .returning({ id: pages.id });
    if (!deleted.length) throw pageNotFound();
    await publish(tx, { type: 'page', pageId });
    await announcePage(tx, { id: pageId, projectId: project.id });
  });
}

export async function listDeletedPages(
  db: Queryable,
  project: ProjectSummary,
): Promise<DeletedPage[]> {
  const rows = await db
    .select({ id: pages.id, title: pages.title, deletedAt: pages.deletedAt })
    .from(pages)
    .where(and(eq(pages.projectId, project.id), isNotNull(pages.deletedAt)))
    .orderBy(desc(pages.deletedAt))
    .limit(PAGE_SIZE);
  return rows.map(({ id, title, deletedAt }) => ({
    id,
    title,
    purgeAt: new Date((deletedAt?.getTime() ?? 0) + PROJECT_RETENTION_DAYS * DAY).toISOString(),
  }));
}

export async function restorePage(
  db: Queryable,
  project: ProjectSummary,
  pageId: string,
): Promise<PageSummary> {
  const [page] = await db
    .update(pages)
    .set({ deletedAt: null })
    .where(and(eq(pages.projectId, project.id), eq(pages.id, pageId), isNotNull(pages.deletedAt)))
    .returning(summaryColumns)
    .catch((error: unknown) => {
      if (!isUniqueViolation(error, TITLE_CONSTRAINT)) throw error;
      throw new AppError(
        'title_taken',
        '同じタイトルの新しいページがあります。そちらのタイトルを変えてから、戻してください',
      );
    });
  if (!page) throw pageNotFound();
  await announcePage(db, { id: pageId, projectId: project.id });
  return toSummary(page);
}
