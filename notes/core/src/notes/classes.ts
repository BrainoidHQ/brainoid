import {
  type NoteClass,
  noteKey,
  type ProjectSummary,
  type PropertyDefinition,
} from '@brainoid/notes-contract';
import { definitionsOf } from '@brainoid/notes-document';
import type { Queryable } from '@brainoid/shared-server';
import { asc, eq, sql } from 'drizzle-orm';
import { noteProperties } from '../schema.ts';
import { contains, findNoteByTitle } from './notes.ts';

/**
 * オントロジーのクラス。種類が「クラス」のノートで、欄の「著者」と「[[人物]]」がプロパティの定義になる。
 *
 * 定義は、書くときの手助けと、一覧の列に使うだけ。違うことを書いても、書かなくても、断らない。
 */

export async function readDefinitions(
  db: Queryable,
  classNoteId: string,
): Promise<PropertyDefinition[]> {
  const rows = await db
    .select({ name: noteProperties.name, values: noteProperties.values })
    .from(noteProperties)
    .where(eq(noteProperties.noteId, classNoteId))
    .orderBy(asc(noteProperties.position));
  return definitionsOf({ type: null, properties: rows });
}

/** 型に選んだ名前が、クラスのノートになっていれば、その定義。改名する前の名前でも見つかる。 */
export async function findClass(
  db: Queryable,
  project: ProjectSummary,
  title: string,
): Promise<NoteClass | null> {
  const note = await findNoteByTitle(db, project, title);
  if (note?.kind !== 'class') return null;
  return { title: note.title, properties: await readDefinitions(db, note.id) };
}

const NAMES = 12;

/** このプロジェクトで使われているプロパティの名前。同じことを、違う名前で書かないようにする。 */
export async function suggestProperties(
  db: Queryable,
  project: ProjectSummary,
  query: string,
): Promise<string[]> {
  const key = noteKey(query);
  const { rows } = await db.execute<{ name: string }>(sql`
    select max(o.name) as name from note_properties o
    join notes p on p.id = o.note_id and p.deleted_at is null
    where p.project_id = ${project.id} and o.name_key like ${contains(key)}
    group by o.name_key
    order by starts_with(o.name_key, ${key}) desc, count(*) desc, o.name_key
    limit ${NAMES}
  `);
  return rows.map((row) => row.name);
}
