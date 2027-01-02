import {
  DAY_TITLE,
  type DeletedNote,
  isTypeRelation,
  type NoteKind,
  type NoteList,
  type NoteSummary,
  noteKey,
  PROJECT_RETENTION_DAYS,
  type ProjectSummary,
  TYPE_RELATIONS,
} from '@brainoid/contract';
import { $renameReferences } from '@brainoid/document/server';
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { publish } from '../bus.ts';
import { type Database, isUniqueViolation, type Queryable } from '../db/client.ts';
import { droppedClasses, noteAliases, noteSearch, notes } from '../db/schema.ts';
import { AppError, noteNotFound } from '../http/errors.ts';
import { addWork } from '../limits/work.ts';
import { log } from '../log.ts';
import { withAccess } from '../projects/access.ts';
import { findCovers } from './covers.ts';
import { editHeld } from './edit.ts';
import { announceNote, indexNote, saveSearch } from './indexing.ts';
import { renameTidied, scheduleTidying } from './tidied-records.ts';

const PAGE_SIZE = 100;
const SUGGESTIONS = 12;
const DAY = 24 * 60 * 60 * 1000;
/** 改名した人を待たせて、リンクを書き換える量。 */
const REWRITE_MAX = 20;
const REWRITE_BATCH = 5;
const REWRITE_LIMIT_MS = 3_000;
const TITLE_CONSTRAINT = 'notes_title_key_idx';
/** プロパティの名前に使えるタイトル。isRelationNameと同じ決まり。 */
const RELATION_NAME = '^[^\\s:：\\[\\]]([^:：\\[\\]]{0,39}[^\\s:：\\[\\]])?$';

/**
 * 改名に付いていくリンクか。日付のノートを「帰省の初日」と改名しても、`[[2027年1月1日]]` は、その日を指したままにする。
 * 書き換えると、やることの行から、日付がなくなる。
 */
const IS_REWRITTEN = sql`a.alias_key !~ ${DAY_TITLE.source}`;

export const summaryColumns = {
  id: notes.id,
  title: notes.title,
  kind: notes.kind,
  excerpt: notes.excerpt,
  updatedAt: notes.updatedAt,
  isProvisional: notes.isProvisional,
  isPublic: sql<boolean>`${notes.publishedAt} is not null`,
  isPublicationStopped: sql<boolean>`${notes.publicationStopId} is not null`,
};
export type SummaryRow = Omit<NoteSummary, 'updatedAt'> & { updatedAt: Date };
export const toSummary = (row: SummaryRow): NoteSummary => ({
  ...row,
  updatedAt: row.updatedAt.toISOString(),
});

export const inProject = (project: ProjectSummary) =>
  and(eq(notes.projectId, project.id), isNull(notes.deletedAt));

export const list = (values: readonly string[]) =>
  sql`(${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )})`;
export const TYPES = list(TYPE_RELATIONS);

/** likeの記号として読まれる文字を、ただの文字にする。 */
export const contains = (key: string) => `%${key.replace(/[\\%_]/g, '\\$&')}%`;

/** 新しく書かれた順。エージェントが書いた仮のノートは、人のノートを埋もれさせないように、別に見せる。 */
export async function listNotes(
  db: Queryable,
  project: ProjectSummary,
  after: NoteCursor | null,
): Promise<NoteList> {
  const rows = await db
    // 時刻はデータベースの細かさのまま渡す。丸めると、続きを読むときに抜けや重なりが出る。
    .select({ ...summaryColumns, exactTime: sql<string>`${notes.updatedAt}::text` })
    .from(notes)
    .where(
      and(
        inProject(project),
        eq(notes.isProvisional, false),
        after
          ? sql`(${notes.updatedAt}, ${notes.id}) < (${after.time}::timestamptz, ${after.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(notes.updatedAt), desc(notes.id))
    .limit(PAGE_SIZE + 1);
  const shown = rows.slice(0, PAGE_SIZE);
  const last = shown.at(-1);
  const covers = await findCovers(
    db,
    shown.map((row) => row.id),
  );
  return {
    notes: shown.map(({ exactTime: _, ...row }) => ({
      ...toSummary(row),
      cover: covers.get(row.id) ?? null,
    })),
    next: rows.length > PAGE_SIZE && last ? `${last.exactTime}/${last.id}` : null,
    provisional: await countProvisional(db, project),
  };
}

/** 最近書かれたノートのタイトルと、すべてのノートの数。AIが書いた仮のノートは入らない。 */
export async function listTitles(
  db: Queryable,
  project: ProjectSummary,
  limit: number,
): Promise<{ titles: string[]; total: number }> {
  const isListed = and(inProject(project), eq(notes.isProvisional, false));
  const rows = await db
    .select({ title: notes.title })
    .from(notes)
    .where(isListed)
    .orderBy(desc(notes.updatedAt), desc(notes.id))
    .limit(limit);
  return { titles: rows.map(({ title }) => title), total: await db.$count(notes, isListed) };
}

const countProvisional = (db: Queryable, project: ProjectSummary) =>
  db.$count(notes, and(inProject(project), eq(notes.isProvisional, true)));

const cursorSchema = z
  .string()
  .regex(/^\d{4}-[\d :.+-]+\/[0-9a-f-]{36}$/)
  .transform((value) => {
    const [time = '', id = ''] = value.split('/');
    return { time, id };
  });
export type NoteCursor = z.infer<typeof cursorSchema>;

export function readCursor(value: string | undefined): NoteCursor | null {
  if (!value) return null;
  const result = cursorSchema.safeParse(value);
  if (!result.success) throw new AppError('bad_request', '続きの場所を読み取れません');
  return result.data;
}

/**
 * リンクを書いている途中の候補。まだノートがなくても、どこかに書かれたリンクなら候補にする。
 * 著者の欄に書いているなら、著者として使われた名前と、著者に入ると決めたクラスのノートを、
 * 型の欄ならクラスを、先に出す。
 */
export async function suggestTitles(
  db: Queryable,
  project: ProjectSummary,
  query: string,
  relation: string,
  isOnlyFitting = false,
): Promise<string[]> {
  const key = noteKey(query);
  const pattern = contains(key);
  const relationKey = noteKey(relation);
  const { rows } = await db.execute<{ title: string }>(sql`
    with candidate as (
      select id, title, title_key as key, kind::text, updated_at,
        is_provisional
      from notes
      where project_id = ${project.id} and deleted_at is null and title_key like ${pattern}
      union all
      select null, min(target_title), target_key, 'note', null, false
      from links l
      where project_id = ${project.id} and target_key like ${pattern}
        and not exists (
          select 1 from notes p
          where p.project_id = l.project_id and p.title_key = l.target_key and p.deleted_at is null
        )
        and exists (select 1 from notes p where p.id = l.source_id and p.deleted_at is null)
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

/** 今そのタイトルを名乗っているノート。 */
async function findByCurrentTitle(
  db: Queryable,
  project: ProjectSummary,
  title: string,
): Promise<NoteSummary | null> {
  const [note] = await db
    .select(summaryColumns)
    .from(notes)
    .where(and(inProject(project), eq(notes.titleKey, noteKey(title))));
  return note ? toSummary(note) : null;
}

/** タイトルから探す。改名する前の名前でも見つかる。 */
export async function findNoteByTitle(
  db: Queryable,
  project: ProjectSummary,
  title: string,
): Promise<NoteSummary | null> {
  const note = await findByCurrentTitle(db, project, title);
  if (note) return note;
  const [renamed] = await db
    .select(summaryColumns)
    .from(noteAliases)
    .innerJoin(notes, and(eq(notes.id, noteAliases.noteId), isNull(notes.deletedAt)))
    .where(and(eq(noteAliases.projectId, project.id), eq(noteAliases.aliasKey, noteKey(title))));
  return renamed ? toSummary(renamed) : null;
}

export async function getNote(
  db: Queryable,
  project: ProjectSummary,
  noteId: string,
): Promise<NoteSummary> {
  const [note] = await db
    .select(summaryColumns)
    .from(notes)
    .where(and(inProject(project), eq(notes.id, noteId)));
  if (!note) throw noteNotFound();
  return toSummary(note);
}

/** 渡したタイトルのうち、開くと何かがあるもの。本文か、そこを指しているほかのノート。 */
export async function existingTitles(
  db: Queryable,
  project: ProjectSummary,
  titles: readonly string[],
  from: string | null,
): Promise<string[]> {
  const keys = [...new Set(titles.map(noteKey))];
  if (!keys.length) return [];
  const { rows } = await db.execute<{ key: string }>(sql`
    select asked.key from unnest(array[${sql.join(
      keys.map((key) => sql`${key}`),
      sql`, `,
    )}]::text[]) as asked(key)
    where exists (
      select 1 from notes p
      where p.project_id = ${project.id} and p.title_key = asked.key and p.deleted_at is null
    ) or exists (
      select 1 from note_aliases a join notes p on p.id = a.note_id and p.deleted_at is null
      where a.project_id = ${project.id} and a.alias_key = asked.key
    ) or exists (
      select 1 from links l join notes p on p.id = l.source_id and p.deleted_at is null
      where l.project_id = ${project.id} and l.target_key = asked.key
        and l.source_id is distinct from ${from}::uuid
    )
  `);
  const found = new Set(rows.map((row) => row.key));
  return titles.filter((title) => found.has(noteKey(title)));
}

/**
 * 同じタイトルのノートがすでにあれば、それを返す。2人が同時に作っても1つになる。
 * 改名して空いた名前なら、新しいノートを作る。
 */
export async function createNote(
  db: Queryable,
  project: ProjectSummary,
  userId: string,
  title: string,
  kind: NoteKind = 'note',
): Promise<NoteSummary> {
  return withAccess(db, project, userId, async (tx) => {
    const existing = await findByCurrentTitle(tx, project, title);
    if (existing) return existing;
    const created = await insertNote(tx, project, userId, title, kind);
    if (created) return created;
    const winner = await findByCurrentTitle(tx, project, title);
    if (!winner) throw new Error('ノートを作成できませんでした');
    return winner;
  });
}

/** 呼んだ側のトランザクションの中で作る。同じタイトルのノートがあれば、何もせずにnull。 */
export async function insertNote(
  tx: Queryable,
  project: ProjectSummary,
  userId: string,
  title: string,
  kind: NoteKind = 'note',
): Promise<NoteSummary | null> {
  const [created] = await tx
    .insert(notes)
    .values({ projectId: project.id, title, titleKey: noteKey(title), kind, createdBy: userId })
    .onConflictDoNothing()
    .returning(summaryColumns);
  if (!created) return null;
  await saveSearch(tx, { ...created, projectId: project.id }, 0, '');
  return toSummary(created);
}

/** タイトルを変え、このノートへのリンクも書き換える。 */
export async function renameNote(
  db: Database,
  project: ProjectSummary,
  userId: string,
  noteId: string,
  title: string,
): Promise<NoteSummary> {
  const key = noteKey(title);
  const note = await withAccess(db, project, userId, async (tx) => {
    const [before] = await tx
      .select()
      .from(notes)
      .where(and(inProject(project), eq(notes.id, noteId)))
      .for('update');
    if (!before) throw noteNotFound();
    const [after] = await tx
      .update(notes)
      // 名前を付け直したら、使うと決めたということ。
      .set({ title, titleKey: key, isProvisional: false })
      .where(eq(notes.id, noteId))
      .returning(summaryColumns)
      .catch((error: unknown) => {
        if (!isUniqueViolation(error, TITLE_CONSTRAINT)) throw error;
        throw new AppError('title_taken', `「${title}」というノートがすでにあります`);
      });
    const [search] = await tx.select().from(noteSearch).where(eq(noteSearch.noteId, noteId));
    if (search) await saveSearch(tx, { ...before, title }, search.seq, search.body);
    if (before.titleKey !== key) {
      // 非公開のころのタイトルは、外部の人には知らせない。
      const isPublic = before.publishedAt !== null;
      await tx
        .insert(noteAliases)
        .values({ projectId: project.id, aliasKey: before.titleKey, noteId, isPublic })
        .onConflictDoUpdate({
          target: [noteAliases.projectId, noteAliases.aliasKey],
          set: { noteId, isPublic },
        });
    }
    await scheduleTidying(tx, noteId);
    await publish(tx, { type: 'note', noteId });
    await announceNote(tx, before);
    return toSummary(after as SummaryRow);
  });
  // 待たせない分だけ、ここで書き換える。残りは、同期サーバーが続ける。
  const deadline = Date.now() + REWRITE_LIMIT_MS;
  for (let done = 0; done < REWRITE_MAX && Date.now() < deadline; done += REWRITE_BATCH) {
    if ((await rewriteOldLinks(db, REWRITE_BATCH)) < REWRITE_BATCH) return note;
  }
  addWork(await workLeft(db, project, noteId));
  return note;
}

/** まだ書き換えていないリンクを、書き換えるのにかかる時間の目安（ミリ秒）。同期サーバーが、改名した人の代わりに働く。 */
async function workLeft(db: Queryable, project: ProjectSummary, noteId: string): Promise<number> {
  const { rows } = await db.execute<{ count: string; kb: string }>(sql`
    select count(*) as count, coalesce(sum(latest.bytes), 0) / 1024 as kb
    from (
      select distinct l.source_id from note_aliases a
      join links l on l.project_id = a.project_id and l.target_key = a.alias_key
      where a.project_id = ${project.id} and a.note_id = ${noteId}
        and not exists (
          select 1 from notes newer
          where newer.project_id = a.project_id and newer.title_key = a.alias_key
            and newer.deleted_at is null
        ) and ${IS_REWRITTEN}
    ) linking
    left join lateral (
      select octet_length(state) as bytes from note_snapshots
      where note_id = linking.source_id order by seq desc limit 1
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
  const { rows: old } = await db.execute<{ note_id: string; old_key: string; title: string }>(sql`
    select l.source_id as note_id, a.alias_key as old_key, p.title
    from note_aliases a
    join notes p on p.id = a.note_id and p.deleted_at is null
    cross join lateral (
      select source_id from links
      where project_id = a.project_id and target_key = a.alias_key
      union
      select source_id from links
      where project_id = a.project_id and relation_key = a.alias_key and relation_key <> ''
        and relation_key not in ${TYPES} and p.title ~ ${RELATION_NAME} and p.title_key not in ${TYPES}
    ) l
    join notes source on source.id = l.source_id and source.deleted_at is null
    -- 空いた名前で新しいノートが作られていたら、リンクはそちらを指している。
    where not exists (
      select 1 from notes newer
      where newer.project_id = a.project_id and newer.title_key = a.alias_key
        and newer.deleted_at is null
    ) and ${IS_REWRITTEN}
    limit ${limit}
  `);
  for (const { note_id: noteId, old_key: oldKey, title } of old) {
    try {
      await db.transaction(async (tx) => {
        await editHeld(
          tx,
          noteId,
          null,
          () => $renameReferences(oldKey, title),
          (facts) => facts.rename(oldKey, title),
        );
        await renameTidied(tx, noteId, oldKey, title);
      });
      await indexNote(db, noteId);
    } catch (err) {
      log.error({ err, noteId }, '改名したリンクを書き換えられませんでした');
    }
  }
  return old.length;
}

export async function deleteNote(
  db: Queryable,
  project: ProjectSummary,
  userId: string,
  noteId: string,
): Promise<void> {
  await withAccess(db, project, userId, async (tx) => {
    const deleted = await tx
      .update(notes)
      // 参加者ならだれでも元に戻せる。戻しただけで、また公開されないようにする。
      .set({ deletedAt: new Date(), publishedAt: null })
      .where(and(inProject(project), eq(notes.id, noteId)))
      .returning({ kind: notes.kind, titleKey: notes.titleKey });
    const [note] = deleted;
    if (!note) throw noteNotFound();
    if (note.kind === 'class') {
      const dropped = { projectId: project.id, titleKey: note.titleKey };
      await tx.insert(droppedClasses).values(dropped).onConflictDoNothing();
    }
    await publish(tx, { type: 'note', noteId });
    await announceNote(tx, { id: noteId, projectId: project.id });
  });
}

export async function listDeletedNotes(
  db: Queryable,
  project: ProjectSummary,
): Promise<DeletedNote[]> {
  const rows = await db
    .select({ id: notes.id, title: notes.title, deletedAt: notes.deletedAt })
    .from(notes)
    .where(and(eq(notes.projectId, project.id), isNotNull(notes.deletedAt)))
    .orderBy(desc(notes.deletedAt))
    .limit(PAGE_SIZE);
  return rows.map(({ id, title, deletedAt }) => ({
    id,
    title,
    purgeAt: new Date((deletedAt?.getTime() ?? 0) + PROJECT_RETENTION_DAYS * DAY).toISOString(),
  }));
}

export async function restoreNote(
  db: Queryable,
  project: ProjectSummary,
  userId: string,
  noteId: string,
): Promise<NoteSummary> {
  return withAccess(db, project, userId, async (tx) => {
    const [note] = await tx
      .update(notes)
      .set({ deletedAt: null })
      .where(and(eq(notes.projectId, project.id), eq(notes.id, noteId), isNotNull(notes.deletedAt)))
      .returning(summaryColumns)
      .catch((error: unknown) => {
        if (!isUniqueViolation(error, TITLE_CONSTRAINT)) throw error;
        throw new AppError(
          'title_taken',
          '同じタイトルの新しいノートがあります。そのノートのタイトルを変更してから、元に戻してください',
        );
      });
    if (!note) throw noteNotFound();
    await announceNote(tx, { id: noteId, projectId: project.id });
    return toSummary(note);
  });
}
