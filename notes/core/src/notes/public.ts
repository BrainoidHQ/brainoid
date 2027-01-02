import { findUsernames } from '@brainoid/account-core';
import { findFiles, type StoredFile } from '@brainoid/drive-core';
import {
  type NoteFacts,
  noteKey,
  noteTitleSchema,
  type PublicListedNote,
  type PublicNote,
  type PublicNoteList,
  type PublicProject,
  slugSchema,
} from '@brainoid/notes-contract';
import {
  formatMarkdown,
  hideNames,
  type NoteText,
  namesIn,
  parseMarkdown,
} from '@brainoid/notes-document';
import type { Database, Queryable } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import { and, asc, desc, eq, exists, isNotNull, isNull, or, sql } from 'drizzle-orm';
import {
  links,
  noteAliases,
  noteFiles,
  noteProperties,
  noteSnapshots,
  notes,
  projectSlugs,
  projects,
} from '../schema.ts';
import { findCovers } from './covers.ts';
import { excerptOf } from './indexing.ts';
import { TYPES } from './notes.ts';

/**
 * ログインしていない人にも見せるもの。公開中のノートと、その一覧と、プロジェクトの名前だけ。
 * ここから外に出してよいのは、notes/contractの `Public…` に書いたものだけ。
 */

const PAGE_SIZE = 60;
/** 一覧の書き出しのために読む長さ。長いノートが並んでいても、全部は読まない。 */
const HEAD_LENGTH = 2_000;

/**
 * 非公開なのか、もとからないのかは、見分けられないようにする。
 * 公開中のノートがないプロジェクトも、公開をやめたノートも、削除したものも、間違ったURLも、すべて同じ答えにする。
 */
const notPublic = () =>
  new AppError(
    'not_found',
    'このノートは公開されていません。公開が終了したか、URLが間違っています',
  );

/** 公開中のノート。プロジェクトも削除されていないことは、別に確かめる。 */
export const isPublic = and(isNotNull(notes.publishedAt), isNull(notes.deletedAt));
const publicProject = { slug: projects.slug, name: projects.name };

/** 外部の人が開けるURLの名前。前の名前は、公開中のノートがある間に使っていたものだけ。 */
const hasSlug = (slug: string) =>
  and(
    eq(projectSlugs.slug, slug),
    or(eq(projectSlugs.slug, projects.slug), projectSlugs.isPublic),
    isNull(projects.deletedAt),
  );

interface FoundNote {
  id: string;
  projectId: string;
  project: PublicProject;
  title: string;
}

/** 外部の人が開いたURLから、公開中のノートを探す。公開している間に使っていた前のタイトルでも見つかる。 */
export async function findPublicNote(
  db: Queryable,
  slug: string,
  title: string,
): Promise<FoundNote | null> {
  const asked = noteTitleSchema.safeParse(title);
  if (!slugSchema.safeParse(slug).success || !asked.success) return null;
  const key = noteKey(asked.data);
  // データベースに渡せない文字。
  if (key.includes('\0')) return null;
  const isNow = eq(notes.titleKey, key);
  const wasOpen = db
    .select({ noteId: noteAliases.noteId })
    .from(noteAliases)
    .where(
      and(
        eq(noteAliases.projectId, notes.projectId),
        eq(noteAliases.aliasKey, key),
        eq(noteAliases.noteId, notes.id),
        noteAliases.isPublic,
      ),
    );
  const [found] = await db
    .select({ id: notes.id, projectId: projects.id, project: publicProject, title: notes.title })
    .from(projectSlugs)
    .innerJoin(projects, eq(projects.id, projectSlugs.projectId))
    .innerJoin(notes, and(eq(notes.projectId, projects.id), isPublic))
    .where(and(hasSlug(slug), or(isNow, exists(wasOpen))))
    .orderBy(desc(isNow))
    .limit(1);
  return found ?? null;
}

/**
 * 公開中のノートで、画像として見せているファイル。画像のほかのファイルは、リンクが書いてあっても、あることも伝えない。
 * 開くたびに確かめるので、公開をやめると、すぐに見えなくなる。
 */
export async function findPublicImage(
  db: Queryable,
  slug: string,
  fileId: string,
): Promise<StoredFile> {
  const [shown] = slugSchema.safeParse(slug).success
    ? await db
        .select({ projectId: notes.projectId })
        .from(noteFiles)
        .innerJoin(notes, and(eq(notes.id, noteFiles.noteId), isPublic))
        .innerJoin(projects, eq(projects.id, notes.projectId))
        .innerJoin(projectSlugs, eq(projectSlugs.projectId, projects.id))
        .where(and(eq(noteFiles.fileId, fileId), noteFiles.isShown, hasSlug(slug)))
        .limit(1)
    : [];
  const [file] = shown ? await findFiles(db, [fileId]) : [];
  const isSeen =
    file?.projectId === shown?.projectId &&
    file?.shelf === 'images' &&
    file.uploadedAt !== null &&
    file.trashedAt === null;
  if (!file || !isSeen) throw notPublic();
  return file;
}

/**
 * 公開しているかを確かめたときの内容だけを読む。確かめたあとに公開をやめて書き足した分が、
 * 読んでいる途中の人に見えることのないように。
 */
const atOnce = <T>(db: Database, read: (tx: Queryable) => Promise<T>): Promise<T> =>
  db.transaction(read, { isolationLevel: 'repeatable read', accessMode: 'read only' });

export const readPublicNote = (db: Database, slug: string, title: string): Promise<PublicNote> =>
  atOnce(db, (tx) => readNote(tx, slug, title));

export const listPublicNotes = (
  db: Database,
  slug: string,
  skip: number,
): Promise<PublicNoteList> => atOnce(db, (tx) => listNotes(tx, slug, skip));

/** いまのノート。本文から作ってある写しだけを読むので、軽い。 */
async function readNote(db: Queryable, slug: string, title: string): Promise<PublicNote> {
  const note = await findPublicNote(db, slug, title);
  if (!note) throw notPublic();
  const [latest] = await db
    .select({ markdown: noteSnapshots.markdown })
    .from(noteSnapshots)
    .where(eq(noteSnapshots.noteId, note.id))
    .orderBy(desc(noteSnapshots.seq))
    .limit(1);
  const written = {
    lines: parseMarkdown(latest?.markdown ?? ''),
    facts: await readFacts(db, note.id),
  };
  const [shown = written] = await hidePeople(db, [written]);
  return {
    project: note.project,
    title: note.title,
    facts: shown.facts,
    markdown: formatMarkdown(shown.lines),
    links: await findPublicLinks(db, note.id),
  };
}

/** 公開中のノートの一覧。1つもなければ、プロジェクトがあることも伝えない。 */
async function listNotes(db: Queryable, slug: string, skip: number): Promise<PublicNoteList> {
  if (!slugSchema.safeParse(slug).success) throw notPublic();
  const published = db
    .select({ id: notes.id })
    .from(notes)
    .where(and(eq(notes.projectId, projects.id), isPublic));
  const [project] = await db
    .select({ id: projects.id, shown: publicProject })
    .from(projectSlugs)
    .innerJoin(projects, eq(projects.id, projectSlugs.projectId))
    .where(and(hasSlug(slug), exists(published)));
  if (!project) throw notPublic();

  const rows = await db
    .select({ id: notes.id, title: notes.title })
    .from(notes)
    .where(and(eq(notes.projectId, project.id), isPublic))
    .orderBy(desc(notes.publishedAt), desc(notes.id))
    .limit(PAGE_SIZE + 1)
    .offset(skip);
  const listed = rows.slice(0, PAGE_SIZE);
  return {
    project: project.shown,
    notes: await describe(db, listed),
    next: rows.length > PAGE_SIZE ? skip + PAGE_SIZE : null,
  };
}

async function describe(
  db: Queryable,
  listed: readonly { id: string; title: string }[],
): Promise<PublicListedNote[]> {
  const ids = listed.map(({ id }) => id);
  const covers = await findCovers(db, ids);
  const heads = await readHeads(db, ids);
  // 一覧に出す書き出し（notes.excerpt）には、人の名前も、ほかのプロジェクトの名前も、そのまま入っている。
  const shown = await hidePeople(
    db,
    ids.map((id) => ({ lines: parseMarkdown(heads.get(id) ?? ''), facts: NO_FACTS })),
  );
  return listed.map(({ id, title }, n) => ({
    title,
    excerpt: excerptOf(shown[n]?.lines ?? []),
    cover: covers.get(id) ?? null,
  }));
}

const NO_FACTS: NoteFacts = { type: null, properties: [] };

/** 本文の初めの部分。 */
async function readHeads(db: Queryable, ids: readonly string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const { rows } = await db.execute<{ id: string; head: string; is_cut: boolean }>(sql`
    select n.id, left(latest.markdown, ${HEAD_LENGTH}) as head,
      char_length(latest.markdown) > ${HEAD_LENGTH} as is_cut
    from notes n
    cross join lateral (
      select markdown from note_snapshots where note_id = n.id order by seq desc limit 1
    ) latest
    where n.id in ${ids}
  `);
  // 切れ目にかかった名前は、名前だと見分けられず、伏せられない。書きかけのメンションとリンクは、外しておく。
  const unfinished = /(?:[@＠]\S{0,60}|\[\[[^\]\n]*\]?)$/u;
  return new Map(
    rows.map(({ id, head, is_cut: isCut }) => [id, isCut ? head.replace(unfinished, '') : head]),
  );
}

/** 参加者の名前と、ほかのプロジェクトの名前を伏せる。 */
async function hidePeople(db: Queryable, texts: readonly NoteText[]): Promise<NoteText[]> {
  // いまの参加者だけに絞ると、抜けた人や退会した人の名前が、いなくなったとたんに表に出てしまう。
  const people = await findUsernames(db, texts.flatMap(namesIn));
  return texts.map((text) => hideNames(text, (name) => people.has(noteKey(name))));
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

/** 行き先も公開しているリンク。ほかのリンクの行き先は、あるともないとも伝えない。 */
async function findPublicLinks(db: Queryable, noteId: string): Promise<string[]> {
  const { rows } = await db.execute<{ title: string }>(sql`
    select distinct on (p.id) p.title
    from links l
    join notes p on p.project_id = l.project_id and p.title_key = l.target_key
      and p.deleted_at is null and p.published_at is not null
    where l.source_id = ${noteId}
  `);
  return rows.map(({ title }) => title);
}
