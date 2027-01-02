import {
  findPresetClass,
  type NoteClass,
  noteKey,
  PRESET_CLASSES,
  type ProjectSummary,
} from '@brainoid/notes-contract';
import type { Database, Queryable } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import { sql } from 'drizzle-orm';
import { findClass } from './classes.ts';
import { findNoteByTitle, list, TYPES } from './notes.ts';
import { importNotes } from './transfer.ts';

/**
 * 最初から用意してあるクラスを、選ばれたときにだけ、クラスのノートにする。
 * 使わないものは一覧に並ばず、作ったあとは、ふつうのノートとして書き換えたり消したりできる。
 */

/**
 * まだ選べるもの。同じ名前のノート（改名する前の名前も含む）があるか、もう型として使われていれば、出さない。
 * クラスを消して、型の名前だけを使い続けている人に、消したはずのものを作り直さないため。
 */
export async function listPresetClasses(db: Queryable, project: ProjectSummary): Promise<string[]> {
  const keys = list(PRESET_CLASSES.map(({ title }) => noteKey(title)));
  const { rows } = await db.execute<{ key: string }>(sql`
    select title_key as key from notes
    where project_id = ${project.id} and title_key in ${keys} and deleted_at is null
    union
    select a.alias_key from note_aliases a
    join notes p on p.id = a.note_id and p.deleted_at is null
    where a.project_id = ${project.id} and a.alias_key in ${keys}
    union
    select l.target_key from links l
    join notes p on p.id = l.source_id and p.deleted_at is null
    where l.project_id = ${project.id} and l.target_key in ${keys} and l.relation_key in ${TYPES}
  `);
  const used = new Set(rows.map(({ key }) => key));
  return PRESET_CLASSES.map(({ title }) => title).filter((title) => !used.has(noteKey(title)));
}

/** クラスのノートを作る。同じ名前のノートがあれば、手を付けずに、いまの定義を返す。 */
export async function addPresetClass(
  db: Database,
  project: ProjectSummary,
  userId: string,
  title: string,
): Promise<NoteClass | null> {
  const preset = findPresetClass(title);
  if (!preset) throw new AppError('bad_request', 'この名前のクラスは用意されていません');
  if (!(await findNoteByTitle(db, project, preset.title))) {
    const properties = preset.properties.map(({ name, value }) => ({ name, values: [value] }));
    await importNotes(db, project, userId, [
      {
        title: preset.title,
        kind: 'class',
        markdown: describe(preset.title),
        facts: { type: null, properties },
      },
    ]);
  }
  return findClass(db, project, preset.title);
}

const describe = (title: string) => `\
型に「${title}」を選んだノートには、上のプロパティの欄が表示されます。使い方に合わせて、追加や削除ができます。
「${title}」のノートは、この下に一覧で表示されます。`;
