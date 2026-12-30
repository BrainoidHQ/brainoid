import {
  type CollectedPage,
  type CollectionGroup,
  type LinkingPages,
  type PageCollection,
  type PageSummary,
  type ProjectSummary,
  pageKey,
  type RelatedPages,
  type SharedTarget,
} from '@brainoid/contract';
import { and, inArray, type SQL, sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { pageProperties } from '../db/schema.ts';
import { readDefinitions } from './classes.ts';
import { findCovers } from './covers.ts';
import { findPageByTitle, list, TYPES } from './pages.ts';

/**
 * ページのつながり。どれも名前で引くので、まだないページのタイトルでも使える。
 * 本を1冊書いただけで、著者のページを作らなくても、著者別の一覧ができる。
 */

const LINKING_PAGES = 50;
const LINKING_PAGES_ALL = 1_000;
const SHARED_TARGETS = 20;
const SHARED_PAGES = 5;
const COLLECTED_PAGES = 500;
const RELATION_CHOICES = 10;
const COLUMNS_MAX = 12;

type PageRow = {
  id: string;
  title: string;
  kind: PageSummary['kind'];
  excerpt: string;
  updated_at: Date;
  is_provisional: boolean;
  public_id: string | null;
  is_publication_stopped: boolean;
};
/** どの一覧でも、エージェントが書いた仮のページは後ろに置く。 */
const COLUMNS = sql`p.id, p.title, p.kind, p.excerpt, p.updated_at,
  p.provisional_run_id is not null as is_provisional,
  case when p.published_at is not null then p.public_id end as public_id,
  p.publication_stop_id is not null as is_publication_stopped`;
const NEWEST = sql`p.provisional_run_id is not null, p.updated_at desc, p.id`;
const toPage = (row: PageRow): PageSummary => ({
  id: row.id,
  title: row.title,
  kind: row.kind,
  excerpt: row.excerpt,
  updatedAt: new Date(row.updated_at).toISOString(),
  isProvisional: row.is_provisional,
  publicId: row.public_id,
  isPublicationStopped: row.is_publication_stopped,
});
const toCollected = (row: PageRow): CollectedPage => ({
  ...toPage(row),
  cover: null,
  values: [],
});

/** クラスのページのプロパティの定義は、そのページのことを言っていないので、ただのリンクとして見せる。 */
const RELATION_KEY = sql`case when is_definition then '' else relation_key end`;
const RELATION_NAME = sql`case when is_definition then '' else relation_name end`;

interface Subject {
  /** まだないページならnull。 */
  id: string | null;
  isClass: boolean;
  /** 今の名前と、リンクの書き換えが済んでいないかもしれない前の名前。 */
  keys: SQL;
}

async function findSubject(db: Database, project: ProjectSummary, title: string): Promise<Subject> {
  const page = await findPageByTitle(db, project, title);
  if (!page) return { id: null, isClass: false, keys: list([pageKey(title)]) };
  const { rows } = await db.execute<{ alias_key: string }>(sql`
    select alias_key from page_aliases a
    where project_id = ${project.id} and page_id = ${page.id} and not exists (
      select 1 from pages newer
      where newer.project_id = a.project_id and newer.title_key = a.alias_key
        and newer.deleted_at is null
    )
  `);
  return {
    id: page.id,
    isClass: page.kind === 'class',
    keys: list([pageKey(page.title), ...rows.map((row) => row.alias_key)]),
  };
}

export async function findRelated(
  db: Database,
  project: ProjectSummary,
  title: string,
  isAll: boolean,
): Promise<RelatedPages> {
  const subject = await findSubject(db, project, title);
  const [linking, shared, collected] = await Promise.all([
    findLinking(db, project, subject, isAll ? LINKING_PAGES_ALL : LINKING_PAGES),
    subject.id ? findShared(db, project, subject) : [],
    countCollected(db, project, subject),
  ]);
  return { linking, shared, collected };
}

/** このページを指しているページを、関係名ごとに。型のページに並ぶ分は、一覧のほうで見せる。 */
async function findLinking(
  db: Database,
  project: ProjectSummary,
  { id, keys }: Subject,
  limit: number,
): Promise<LinkingPages[]> {
  type Row = PageRow & { relation_key: string; relation: string; total: string };
  const { rows } = await db.execute<Row>(sql`
    with direct as (
      select source_id, ${RELATION_KEY} as relation_key, max(${RELATION_NAME}) as relation
      from links
      where project_id = ${project.id} and target_key in ${keys}
        and source_id is distinct from ${id}::uuid
      group by source_id, 2
    ), ranked as (
      select d.relation_key, d.relation, ${COLUMNS},
        count(*) over (partition by d.relation_key) as total,
        row_number() over (partition by d.relation_key order by ${NEWEST}) as place
      from direct d
      join pages p on p.id = d.source_id and p.deleted_at is null
      where d.relation_key not in ${TYPES}
        -- 「著者」として並ぶページを、ただのリンクとしてもう一度は並べない。
        and not (d.relation_key = '' and exists (
          select 1 from direct named where named.source_id = d.source_id and named.relation_key <> ''
        ))
    )
    select * from ranked where place <= ${limit}
    order by relation_key = '', total desc, relation_key, place
  `);
  const groups = new Map<string, LinkingPages>();
  for (const row of rows) {
    const { relation_key: key, relation, total } = row;
    const group = groups.get(key) ?? { relation, pages: [], total: Number(total) };
    group.pages.push(toPage(row));
    groups.set(key, group);
  }
  return [...groups.values()];
}

/**
 * このページと同じ先を指しているページ。同じ著者の別の本や、同じ話題のメモが見つかる。
 * クラスの定義の「著者:: [[人物]]」と、型の「型:: [[人物]]」は、人物の話をしているわけではないので、
 * どちらの側でも数えない。型が同じページは、型のページの一覧で見られる。
 */
async function findShared(
  db: Database,
  project: ProjectSummary,
  { id, keys }: Subject,
): Promise<SharedTarget[]> {
  type Row = PageRow & {
    target_key: string;
    target: string;
    relation: string;
    total: string;
  };
  const { rows } = await db.execute<Row>(sql`
    with mine as (
      select distinct on (target_key) target_key, target_title, relation_key, relation_name, position
      from links
      where source_id = ${id} and target_key not in ${keys} and relation_key not in ${TYPES}
        and not is_definition
      order by target_key, relation_key = '', position
    ), target as (
      select * from mine order by relation_key = '', position limit ${SHARED_TARGETS}
    )
    select t.target_key, coalesce(page.title, t.target_title) as target,
      t.relation_name as relation, other.*
    from target t
    left join pages page on page.project_id = ${project.id} and page.title_key = t.target_key
      and page.deleted_at is null
    cross join lateral (
      select ${COLUMNS}, count(*) over () as total
      from (
        select distinct source_id from links
        where project_id = ${project.id} and target_key = t.target_key and source_id <> ${id}
          and relation_key not in ${TYPES} and not is_definition
      ) l
      join pages p on p.id = l.source_id and p.deleted_at is null
      -- このページを直接指しているページは、もう上に並んでいる。
      where not exists (
        select 1 from links direct
        where direct.source_id = p.id and direct.target_key in ${keys}
      )
      order by ${NEWEST}
      limit ${SHARED_PAGES}
    ) other
    order by t.relation_key = '', t.position, other.is_provisional, other.updated_at desc, other.id
  `);
  const groups = new Map<string, SharedTarget>();
  for (const row of rows) {
    const group = groups.get(row.target_key) ?? {
      title: row.target,
      relation: row.relation,
      pages: [],
      total: Number(row.total),
    };
    group.pages.push(toPage(row));
    groups.set(row.target_key, group);
  }
  return [...groups.values()];
}

// ---- 型のページと、関係名のページ ----

/** 型に、このページを選んだページ。 */
const byType = (project: ProjectSummary, { keys }: Subject) => sql`
  select distinct l.source_id from links l
  join pages p on p.id = l.source_id and p.deleted_at is null
  where l.project_id = ${project.id} and l.target_key in ${keys} and l.relation_key in ${TYPES}
`;
/** このページの名前の欄に、リンクを書いたページ。 */
const byRelation = (project: ProjectSummary, { keys }: Subject) => sql`
  select distinct l.source_id from links l
  join pages p on p.id = l.source_id and p.deleted_at is null
  where l.project_id = ${project.id} and l.relation_key in ${keys} and l.relation_key <> ''
    and not l.is_definition
`;

async function countCollected(
  db: Database,
  project: ProjectSummary,
  subject: Subject,
): Promise<number> {
  const { rows } = await db.execute<{ typed: string; related: string }>(sql`
    select (select count(*) from (${byType(project, subject)}) t) as typed,
      (select count(*) from (${byRelation(project, subject)}) r) as related
  `);
  return Number(rows[0]?.typed) || Number(rows[0]?.related) || 0;
}

export async function collectPages(
  db: Database,
  project: ProjectSummary,
  title: string,
  by: string,
): Promise<PageCollection> {
  const subject = await findSubject(db, project, title);
  const typed = await collectFrom(db, project, byType(project, subject), pageKey(by), null);
  if (typed.total > 0) {
    const found = await withColumns(db, subject, typed);
    return { kind: 'type', ...found, groups: await withCovers(db, found.groups) };
  }
  const related = byRelation(project, subject);
  const found = await collectFrom(db, project, related, null, subject.keys);
  return { kind: 'relation', ...found, groups: await withCovers(db, found.groups) };
}

const idsOf = (groups: readonly CollectionGroup[]) => [
  ...new Set(groups.flatMap((group) => group.pages.map((page) => page.id))),
];

/** グリッドで見るときの、カバー画像を添える。 */
async function withCovers(db: Database, groups: CollectionGroup[]): Promise<CollectionGroup[]> {
  const covers = await findCovers(db, idsOf(groups));
  return groups.map((group) => ({
    ...group,
    pages: group.pages.map((page) => ({ ...page, cover: covers.get(page.id) ?? null })),
  }));
}

/** クラスのページなら、決めてあるプロパティを列にして、それぞれのページの値を添える。 */
async function withColumns(
  db: Database,
  { id, isClass }: Subject,
  collected: Omit<PageCollection, 'kind'>,
): Promise<Omit<PageCollection, 'kind'>> {
  const definitions = id && isClass ? await readDefinitions(db, id) : [];
  const columns = definitions.map(({ name }) => name).slice(0, COLUMNS_MAX);
  if (!columns.length) return collected;
  const keys = columns.map(pageKey);
  const rows = await db
    .select()
    .from(pageProperties)
    .where(
      and(
        inArray(pageProperties.pageId, idsOf(collected.groups)),
        inArray(pageProperties.nameKey, keys),
      ),
    );
  const values = new Map(rows.map((row) => [`${row.pageId} ${row.nameKey}`, row.values]));
  const place = (name: string) => {
    const index = keys.indexOf(pageKey(name));
    return index === -1 ? keys.length : index;
  };
  return {
    ...collected,
    columns,
    // まとめ方も、クラスで決めた順に並べる。
    relations: collected.relations.toSorted((a, b) => place(a) - place(b)),
    groups: collected.groups.map((group) => ({
      ...group,
      pages: group.pages.map((page) => ({
        ...page,
        values: keys.map((key) => values.get(`${page.id} ${key}`) ?? []),
      })),
    })),
  };
}

/** membersに入るページを、関係名の先ごとにまとめる。byもkeysもなければ、まとめずに新しい順。 */
async function collectFrom(
  db: Database,
  project: ProjectSummary,
  members: SQL,
  by: string | null,
  keys: SQL | null,
): Promise<Omit<PageCollection, 'kind'>> {
  const grouping = keys ? sql`in ${keys}` : sql`= ${by || null}`;
  type Row = PageRow & {
    all_count: string;
    target_key: string | null;
    target: string | null;
    relation: string | null;
  };
  const [{ rows }, relations] = await Promise.all([
    db.execute<Row>(sql`
      with member as (
        select ${COLUMNS}, count(*) over () as all_count
        from pages p where p.id in (${members})
        order by ${NEWEST}
        limit ${COLLECTED_PAGES}
      )
      select m.*, l.target_key, l.relation_name as relation,
        coalesce(page.title, l.target_title) as target
      from member m
      left join links l on l.source_id = m.id and l.relation_key ${grouping}
        and not l.is_definition
      left join pages page on page.project_id = ${project.id} and page.title_key = l.target_key
        and page.deleted_at is null
      order by m.is_provisional, m.updated_at desc, m.id, l.position
    `),
    keys ? [] : findRelations(db, members),
  ]);

  const groups = new Map<string | null, CollectionGroup>();
  for (const row of rows) {
    const group = groups.get(row.target_key) ?? {
      title: row.target_key === null ? null : row.target,
      pages: [],
    };
    group.pages.push(toCollected(row));
    groups.set(row.target_key, group);
  }
  // 多く集まったところから。まとめる先のないページは、最後に置く。
  const sorted = [...groups.values()].sort(
    (a, b) =>
      Number(a.title === null) - Number(b.title === null) ||
      b.pages.length - a.pages.length ||
      (a.title ?? '').localeCompare(b.title ?? '', 'ja'),
  );
  const used = rows.find((row) => row.relation !== null)?.relation ?? null;
  return {
    by: used,
    relations,
    columns: [],
    groups: sorted,
    total: Number(rows[0]?.all_count ?? 0),
    shown: new Set(rows.map((row) => row.id)).size,
  };
}

/** この型のページによく書かれている関係名。まとめ方の候補になる。 */
async function findRelations(db: Database, members: SQL): Promise<string[]> {
  const { rows } = await db.execute<{ name: string }>(sql`
    select max(relation_name) as name from links
    where source_id in (${members}) and relation_key <> '' and relation_key not in ${TYPES}
      and not is_definition
    group by relation_key
    order by count(distinct source_id) desc, relation_key
    limit ${RELATION_CHOICES}
  `);
  return rows.map((row) => row.name);
}
