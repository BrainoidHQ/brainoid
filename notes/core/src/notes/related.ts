import {
  type CollectedNote,
  type CollectionGroup,
  type LinkingNotes,
  type NoteCollection,
  type NoteSummary,
  noteKey,
  type ProjectSummary,
  type RelatedNotes,
  type SharedTarget,
} from '@brainoid/notes-contract';
import type { Database } from '@brainoid/shared-server';
import { and, inArray, type SQL, sql } from 'drizzle-orm';
import { noteProperties } from '../schema.ts';
import { readDefinitions } from './classes.ts';
import { findCovers } from './covers.ts';
import { findNoteByTitle, list, TYPES } from './notes.ts';

/**
 * ノートのつながり。どれも名前で引くので、まだないノートのタイトルでも使える。
 * 本を1冊書いただけで、著者のノートを作らなくても、著者別の一覧ができる。
 */

const LINKING_NOTES = 50;
const LINKING_NOTES_ALL = 1_000;
const SHARED_TARGETS = 20;
const SHARED_NOTES = 5;
const COLLECTED_NOTES = 500;
const RELATION_CHOICES = 10;
const COLUMNS_MAX = 12;

type NoteRow = {
  id: string;
  title: string;
  kind: NoteSummary['kind'];
  excerpt: string;
  updated_at: Date;
  is_provisional: boolean;
  is_public: boolean;
  is_publication_stopped: boolean;
};
/** どの一覧でも、エージェントが書いた仮のノートは後ろに置く。 */
const COLUMNS = sql`p.id, p.title, p.kind, p.excerpt, p.updated_at,
  p.is_provisional,
  p.published_at is not null as is_public,
  p.publication_stop_id is not null as is_publication_stopped`;
const NEWEST = sql`p.is_provisional, p.updated_at desc, p.id`;
const toNote = (row: NoteRow): NoteSummary => ({
  id: row.id,
  title: row.title,
  kind: row.kind,
  excerpt: row.excerpt,
  updatedAt: new Date(row.updated_at).toISOString(),
  isProvisional: row.is_provisional,
  isPublic: row.is_public,
  isPublicationStopped: row.is_publication_stopped,
});
const toCollected = (row: NoteRow): CollectedNote => ({
  ...toNote(row),
  cover: null,
  values: [],
});

/** クラスのノートのプロパティの定義は、そのノートのことを言っていないので、ただのリンクとして見せる。 */
const RELATION_KEY = sql`case when is_definition then '' else relation_key end`;
const RELATION_NAME = sql`case when is_definition then '' else relation_name end`;

interface Subject {
  /** まだないノートならnull。 */
  id: string | null;
  isClass: boolean;
  /** 今の名前と、リンクの書き換えが済んでいないかもしれない前の名前。 */
  keys: SQL;
}

async function findSubject(db: Database, project: ProjectSummary, title: string): Promise<Subject> {
  const note = await findNoteByTitle(db, project, title);
  if (!note) return { id: null, isClass: false, keys: list([noteKey(title)]) };
  const { rows } = await db.execute<{ alias_key: string }>(sql`
    select alias_key from note_aliases a
    where project_id = ${project.id} and note_id = ${note.id} and not exists (
      select 1 from notes newer
      where newer.project_id = a.project_id and newer.title_key = a.alias_key
        and newer.deleted_at is null
    )
  `);
  return {
    id: note.id,
    isClass: note.kind === 'class',
    keys: list([noteKey(note.title), ...rows.map((row) => row.alias_key)]),
  };
}

export async function findRelated(
  db: Database,
  project: ProjectSummary,
  title: string,
  isAll: boolean,
): Promise<RelatedNotes> {
  const subject = await findSubject(db, project, title);
  const [linking, shared, collected] = await Promise.all([
    findLinking(db, project, subject, isAll ? LINKING_NOTES_ALL : LINKING_NOTES),
    subject.id ? findShared(db, project, subject) : [],
    countCollected(db, project, subject),
  ]);
  return { linking, shared, collected };
}

/** このノートを指しているノートを、関係名ごとに。型のノートに並ぶ分は、一覧のほうで見せる。 */
async function findLinking(
  db: Database,
  project: ProjectSummary,
  { id, keys }: Subject,
  limit: number,
): Promise<LinkingNotes[]> {
  type Row = NoteRow & { relation_key: string; relation: string; total: string };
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
      join notes p on p.id = d.source_id and p.deleted_at is null
      where d.relation_key not in ${TYPES}
        -- 「著者」として並ぶノートを、ただのリンクとしてもう一度は並べない。
        and not (d.relation_key = '' and exists (
          select 1 from direct named where named.source_id = d.source_id and named.relation_key <> ''
        ))
    )
    select * from ranked where place <= ${limit}
    order by relation_key = '', total desc, relation_key, place
  `);
  const groups = new Map<string, LinkingNotes>();
  for (const row of rows) {
    const { relation_key: key, relation, total } = row;
    const group = groups.get(key) ?? { relation, notes: [], total: Number(total) };
    group.notes.push(toNote(row));
    groups.set(key, group);
  }
  return [...groups.values()];
}

/**
 * このノートと同じ先を指しているノート。同じ著者の別の本や、同じ話題のメモが見つかる。
 * クラスの定義の「著者:: [[人物]]」と、型の「型:: [[人物]]」は、人物の話をしているわけではないので、
 * どちらの側でも数えない。型が同じノートは、型のノートの一覧で見られる。
 */
async function findShared(
  db: Database,
  project: ProjectSummary,
  { id, keys }: Subject,
): Promise<SharedTarget[]> {
  type Row = NoteRow & {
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
    select t.target_key, coalesce(note.title, t.target_title) as target,
      t.relation_name as relation, other.*
    from target t
    left join notes note on note.project_id = ${project.id} and note.title_key = t.target_key
      and note.deleted_at is null
    cross join lateral (
      select ${COLUMNS}, count(*) over () as total
      from (
        select distinct source_id from links
        where project_id = ${project.id} and target_key = t.target_key and source_id <> ${id}
          and relation_key not in ${TYPES} and not is_definition
      ) l
      join notes p on p.id = l.source_id and p.deleted_at is null
      -- このノートを直接指しているノートは、もう上に並んでいる。
      where not exists (
        select 1 from links direct
        where direct.source_id = p.id and direct.target_key in ${keys}
      )
      order by ${NEWEST}
      limit ${SHARED_NOTES}
    ) other
    order by t.relation_key = '', t.position, other.is_provisional, other.updated_at desc, other.id
  `);
  const groups = new Map<string, SharedTarget>();
  for (const row of rows) {
    const group = groups.get(row.target_key) ?? {
      title: row.target,
      relation: row.relation,
      notes: [],
      total: Number(row.total),
    };
    group.notes.push(toNote(row));
    groups.set(row.target_key, group);
  }
  return [...groups.values()];
}

// ---- 型のノートと、関係名のノート ----

/** 型に、このノートを選んだノート。 */
const byType = (project: ProjectSummary, { keys }: Subject) => sql`
  select distinct l.source_id from links l
  join notes p on p.id = l.source_id and p.deleted_at is null
  where l.project_id = ${project.id} and l.target_key in ${keys} and l.relation_key in ${TYPES}
`;
/** この型のノートの番号を選ぶ問い合わせ。型のノートを改名する前の名前で書かれたものも入る。 */
export const ofType = async (db: Database, project: ProjectSummary, title: string): Promise<SQL> =>
  byType(project, await findSubject(db, project, title));
/** このノートの名前の欄に、リンクを書いたノート。 */
const byRelation = (project: ProjectSummary, { keys }: Subject) => sql`
  select distinct l.source_id from links l
  join notes p on p.id = l.source_id and p.deleted_at is null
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

export async function collectNotes(
  db: Database,
  project: ProjectSummary,
  title: string,
  by: string,
): Promise<NoteCollection> {
  const subject = await findSubject(db, project, title);
  const typed = await collectFrom(db, project, byType(project, subject), noteKey(by), null);
  if (typed.total > 0) {
    const found = await withColumns(db, subject, typed);
    return { kind: 'type', ...found, groups: await withCovers(db, found.groups) };
  }
  const related = byRelation(project, subject);
  const found = await collectFrom(db, project, related, null, subject.keys);
  return { kind: 'relation', ...found, groups: await withCovers(db, found.groups) };
}

const idsOf = (groups: readonly CollectionGroup[]) => [
  ...new Set(groups.flatMap((group) => group.notes.map((note) => note.id))),
];

/** グリッドで見るときの、カバー画像を添える。 */
async function withCovers(db: Database, groups: CollectionGroup[]): Promise<CollectionGroup[]> {
  const covers = await findCovers(db, idsOf(groups));
  return groups.map((group) => ({
    ...group,
    notes: group.notes.map((note) => ({ ...note, cover: covers.get(note.id) ?? null })),
  }));
}

/** クラスのノートなら、決めてあるプロパティを列にして、それぞれのノートの値を添える。 */
async function withColumns(
  db: Database,
  { id, isClass }: Subject,
  collected: Omit<NoteCollection, 'kind'>,
): Promise<Omit<NoteCollection, 'kind'>> {
  const definitions = id && isClass ? await readDefinitions(db, id) : [];
  const columns = definitions.map(({ name }) => name).slice(0, COLUMNS_MAX);
  if (!columns.length) return collected;
  const keys = columns.map(noteKey);
  const rows = await db
    .select()
    .from(noteProperties)
    .where(
      and(
        inArray(noteProperties.noteId, idsOf(collected.groups)),
        inArray(noteProperties.nameKey, keys),
      ),
    );
  const values = new Map(rows.map((row) => [`${row.noteId} ${row.nameKey}`, row.values]));
  const place = (name: string) => {
    const index = keys.indexOf(noteKey(name));
    return index === -1 ? keys.length : index;
  };
  return {
    ...collected,
    columns,
    // まとめ方も、クラスで決めた順に並べる。
    relations: collected.relations.toSorted((a, b) => place(a) - place(b)),
    groups: collected.groups.map((group) => ({
      ...group,
      notes: group.notes.map((note) => ({
        ...note,
        values: keys.map((key) => values.get(`${note.id} ${key}`) ?? []),
      })),
    })),
  };
}

/** membersに入るノートを、関係名の先ごとにまとめる。byもkeysもなければ、まとめずに新しい順。 */
async function collectFrom(
  db: Database,
  project: ProjectSummary,
  members: SQL,
  by: string | null,
  keys: SQL | null,
): Promise<Omit<NoteCollection, 'kind'>> {
  const grouping = keys ? sql`in ${keys}` : sql`= ${by || null}`;
  type Row = NoteRow & {
    all_count: string;
    target_key: string | null;
    target: string | null;
    relation: string | null;
  };
  const [{ rows }, relations] = await Promise.all([
    db.execute<Row>(sql`
      with member as (
        select ${COLUMNS}, count(*) over () as all_count
        from notes p where p.id in (${members})
        order by ${NEWEST}
        limit ${COLLECTED_NOTES}
      )
      select m.*, l.target_key, l.relation_name as relation,
        coalesce(note.title, l.target_title) as target
      from member m
      left join links l on l.source_id = m.id and l.relation_key ${grouping}
        and not l.is_definition
      left join notes note on note.project_id = ${project.id} and note.title_key = l.target_key
        and note.deleted_at is null
      order by m.is_provisional, m.updated_at desc, m.id, l.position
    `),
    keys ? [] : findRelations(db, members),
  ]);

  const groups = new Map<string | null, CollectionGroup>();
  for (const row of rows) {
    const group = groups.get(row.target_key) ?? {
      title: row.target_key === null ? null : row.target,
      notes: [],
    };
    group.notes.push(toCollected(row));
    groups.set(row.target_key, group);
  }
  // 多く集まったところから。まとめる先のないノートは、最後に置く。
  const sorted = [...groups.values()].sort(
    (a, b) =>
      Number(a.title === null) - Number(b.title === null) ||
      b.notes.length - a.notes.length ||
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

/** この型のノートによく書かれている関係名。まとめ方の候補になる。 */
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
