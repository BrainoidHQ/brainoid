import { type NoteKind, noteKey, type ProjectSummary, TYPE_NAME } from '@brainoid/contract';
import { type SQL, sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { AppError } from '../http/errors.ts';
import { timed } from '../limits/work.ts';
import { list, TYPES } from '../notes/notes.ts';
import { ofType } from '../notes/related.ts';
import { type Condition, compareValues, isComparison, matches, readAmount } from './conditions.ts';

/** 型と欄を使った、ノートの集め方。外部のAIに、どんな型と欄があるかを教え、条件に合うものを集めて返す。 */

/** 一度に調べるノートの数。これより多ければ、型や日付で絞ってもらう。 */
const SCANNED_MAX = 20_000;
const TYPES_MAX = 50;
const NAMES_MAX = 20;
const PROPERTIES_SHOWN = 30;
/** 日付だけで頼まれたときの、1日の始まり。 */
const TIME_ZONE = '+09:00';
const DAY_MS = 24 * 60 * 60 * 1000;

export interface UsedType {
  title: string;
  count: number;
  /** この型のノートに書かれている欄の名前。よく使うものから。 */
  properties: string[];
}

/** プロジェクトにある型と、そのノートによく書かれている欄。 */
export async function listTypes(
  db: Database,
  project: ProjectSummary,
): Promise<{ types: UsedType[]; total: number; notes: number }> {
  const typed = sql`
    select l.target_key as key, l.target_title as title, l.source_id from links l
    join notes p on p.id = l.source_id and p.deleted_at is null
    where l.project_id = ${project.id} and l.relation_key in ${TYPES}
  `;
  const [{ rows: types }, { rows: names }, { rows: counts }] = await Promise.all([
    db.execute<{ key: string; title: string; count: string; total: string }>(sql`
      select t.key, coalesce(max(note.title), max(t.title)) as title,
        count(distinct t.source_id) as count, count(*) over () as total
      from (${typed}) t
      left join notes note on note.project_id = ${project.id} and note.title_key = t.key
        and note.deleted_at is null
      group by t.key order by count desc, t.key limit ${TYPES_MAX}
    `),
    db.execute<{ key: string; name: string }>(sql`
      select key, name from (
        select t.key, max(o.name) as name,
          row_number() over (partition by t.key order by count(*) desc, o.name_key) as place
        from (${typed}) t join note_properties o on o.note_id = t.source_id
        group by t.key, o.name_key
      ) named where place <= ${NAMES_MAX} order by key, place
    `),
    db.execute<{ count: string }>(sql`
      select count(*) as count from notes where project_id = ${project.id} and deleted_at is null
    `),
  ]);
  return {
    types: types.map(({ key, title, count }) => ({
      title,
      count: Number(count),
      properties: names.flatMap((row) => (row.key === key ? [row.name] : [])),
    })),
    total: Number(types[0]?.total ?? 0),
    notes: Number(counts[0]?.count ?? 0),
  };
}

export interface Listing {
  type?: string | undefined;
  where: readonly Condition[];
  updatedFrom?: string | undefined;
  updatedTo?: string | undefined;
  createdFrom?: string | undefined;
  createdTo?: string | undefined;
  /** `updated`、`created`、`title` か、欄の名前。 */
  sortBy: string;
  isDescending: boolean;
  skip: number;
  limit: number;
}

export interface ListedNote {
  id: string;
  title: string;
  kind: NoteKind;
  type: string | null;
  properties: Record<string, string[]>;
  excerpt: string;
  createdAt: Date;
  updatedAt: Date;
  isProvisional: boolean;
}

/** 「2026-03」なら3月1日の始まりから、「2026-03-31」までなら、その日の終わりまで。 */
function readTime(text: string, edge: 'from' | 'to'): Date {
  const amount = readAmount(text);
  const span = amount?.kind === 'number' ? readAmount(`${text}年`) : amount;
  if (span?.kind !== 'day') {
    throw new AppError(
      'bad_request',
      `「${text}」を日付として読めません。「2026-03-01」の形で書いてください`,
    );
  }
  const time = edge === 'from' ? span.from : span.to + DAY_MS;
  return new Date(new Date(time).toISOString().replace('Z', TIME_ZONE));
}

/** 日時の範囲。 */
function between(column: SQL, from: string | undefined, to: string | undefined): SQL {
  const parts = [
    from ? sql`and ${column} >= ${readTime(from, 'from').toISOString()}::timestamptz` : sql``,
    to ? sql`and ${column} < ${readTime(to, 'to').toISOString()}::timestamptz` : sql``,
  ];
  return sql.join(parts, sql` `);
}

function requireSound({ property, op, value }: Condition): void {
  if (op === 'exists' || op === 'missing') return;
  if (!value?.trim()) {
    throw new AppError('bad_request', `「${property}」と比べる value を書いてください`);
  }
  if (isComparison(op) && op !== 'eq' && !readAmount(value)) {
    throw new AppError(
      'bad_request',
      `「${value}」は、大きさを比べられません。数か、「2026-03-01」のような日付を書いてください`,
    );
  }
}

const BUILT_IN = ['updated', 'created', 'title'];

/** 条件に合うノート。AIが書いて、まだ人が確かめていないものは、後ろに置く。 */
export async function listByConditions(
  db: Database,
  project: ProjectSummary,
  listing: Listing,
): Promise<{ notes: ListedNote[]; total: number }> {
  const { type, where, sortBy, isDescending, skip, limit } = listing;
  where.forEach(requireSound);
  const sortKey = BUILT_IN.includes(sortBy) ? null : noteKey(sortBy);
  const keys = [...new Set([...where.map(({ property }) => noteKey(property)), sortKey ?? ''])];
  // 欄が要る条件だけは、先にデータベースで絞る。値は人が書いたままの文字なので、ここに読み出してから比べる。
  const needed = where
    .filter(({ op }) => op !== 'ne' && op !== 'missing')
    .map(
      ({ property }) => sql`and exists (
        select 1 from note_properties o where o.note_id = p.id and o.name_key = ${noteKey(property)}
      )`,
    );
  type Row = {
    id: string;
    title: string;
    created_at: string;
    updated_at: string;
    is_provisional: boolean;
    values: Record<string, string[]> | null;
  };
  const { rows } = await db.execute<Row>(sql`
    select p.id, p.title, p.created_at::text, p.updated_at::text, p.is_provisional, (
      select jsonb_object_agg(o.name_key, to_jsonb(o.values)) from note_properties o
      where o.note_id = p.id and o.name_key in ${list(keys)}
    ) as values
    from notes p
    where p.project_id = ${project.id} and p.deleted_at is null
      ${type ? sql`and p.id in (${await ofType(db, project, type)})` : sql``}
      ${between(sql`p.updated_at`, listing.updatedFrom, listing.updatedTo)}
      ${between(sql`p.created_at`, listing.createdFrom, listing.createdTo)}
      ${sql.join(needed, sql` `)}
    order by p.updated_at desc, p.id
    limit ${SCANNED_MAX + 1}
  `);
  if (rows.length > SCANNED_MAX) {
    throw new AppError('bad_request', 'ノートが多すぎます。型か日付で、もっと絞ってください');
  }
  const found = timed(() => {
    const valuesOf = (row: Row, key: string) => row.values?.[key] ?? [];
    const order = (a: Row, b: Row) => {
      if (sortKey) return compareValues(valuesOf(a, sortKey), valuesOf(b, sortKey), isDescending);
      const sign = isDescending ? -1 : 1;
      if (sortBy === 'title') return sign * a.title.localeCompare(b.title, 'ja');
      const time = (row: Row) => Date.parse(sortBy === 'created' ? row.created_at : row.updated_at);
      return sign * (time(a) - time(b));
    };
    return rows
      .filter((row) =>
        where.every((condition) => matches(valuesOf(row, noteKey(condition.property)), condition)),
      )
      .sort((a, b) => Number(a.is_provisional) - Number(b.is_provisional) || order(a, b));
  });
  const page = found.slice(skip, skip + limit).map(({ id }) => id);
  return { notes: await describeNotes(db, page), total: found.length };
}

/** 番号の順のまま、型と欄を添える。 */
export async function describeNotes(db: Database, ids: readonly string[]): Promise<ListedNote[]> {
  if (!ids.length) return [];
  type Row = {
    id: string;
    title: string;
    kind: NoteKind;
    excerpt: string;
    created_at: string;
    updated_at: string;
    is_provisional: boolean;
    type: string | null;
    properties: { name: string; values: string[] }[] | null;
  };
  const { rows } = await db.execute<Row>(sql`
    select p.id, p.title, p.kind, p.excerpt, p.created_at::text, p.updated_at::text,
      p.is_provisional,
      (select l.target_title from links l
        where l.source_id = p.id and l.relation_key = ${noteKey(TYPE_NAME)} limit 1) as type,
      (select jsonb_agg(jsonb_build_object('name', o.name, 'values', o.values) order by o.position)
        from note_properties o
        where o.note_id = p.id and o.position < ${PROPERTIES_SHOWN}) as properties
    from notes p where p.id in ${list(ids)} and p.deleted_at is null
  `);
  const notes = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = notes.get(id);
    if (!row) return [];
    const { title, kind, excerpt, type } = row;
    return [
      {
        id,
        title,
        kind,
        excerpt,
        type,
        properties: Object.fromEntries(
          (row.properties ?? []).map(({ name, values }) => [name, values]),
        ),
        createdAt: new Date(row.created_at),
        updatedAt: new Date(row.updated_at),
        isProvisional: row.is_provisional,
      },
    ];
  });
}

/** このノートから出ているリンク。まだノートがない先は、idがnull。 */
export async function listLinksFrom(
  db: Database,
  project: ProjectSummary,
  noteId: string,
  limit: number,
): Promise<{ relation: string; title: string; id: string | null }[]> {
  const { rows } = await db.execute<{ relation: string; title: string; id: string | null }>(sql`
    select l.relation_name as relation, coalesce(note.title, l.target_title) as title, note.id
    from links l
    left join notes note on note.project_id = ${project.id} and note.title_key = l.target_key
      and note.deleted_at is null
    where l.source_id = ${noteId}
    order by l.position limit ${limit}
  `);
  return rows;
}
