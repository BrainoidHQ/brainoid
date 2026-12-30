import {
  AI_NAME,
  type NoteVersion,
  type NoteVersionContent,
  type ProjectSummary,
  WITHDRAWN_NAME,
} from '@brainoid/contract';
import { parseMarkdown } from '@brainoid/document';
import { $setLines, readFacts } from '@brainoid/document/server';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Database, Queryable } from '../db/client.ts';
import { noteSnapshots, users } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { editNote } from './edit.ts';
import { closeVersion, indexNote } from './indexing.ts';
import { getNote } from './notes.ts';

const VERSIONS = 200;

const columns = {
  id: noteSnapshots.id,
  savedAt: noteSnapshots.savedAt,
  userIds: noteSnapshots.userIds,
  withAi: noteSnapshots.withAi,
};
type Row = { id: string; savedAt: Date; userIds: string[]; withAi: boolean };

export async function listVersions(
  db: Database,
  project: ProjectSummary,
  noteId: string,
): Promise<NoteVersion[]> {
  await getNote(db, project, noteId);
  // いま書いたばかりの分も、先頭の版として見えるようにする。
  await indexNote(db, noteId);
  const rows = await db
    .select(columns)
    .from(noteSnapshots)
    .where(eq(noteSnapshots.noteId, noteId))
    .orderBy(desc(noteSnapshots.seq))
    .limit(VERSIONS);
  return withNames(db, rows);
}

export async function getVersion(
  db: Database,
  project: ProjectSummary,
  noteId: string,
  versionId: string,
): Promise<NoteVersionContent> {
  await getNote(db, project, noteId);
  const [row] = await db
    .select({ ...columns, state: noteSnapshots.state, markdown: noteSnapshots.markdown })
    .from(noteSnapshots)
    .where(and(eq(noteSnapshots.noteId, noteId), eq(noteSnapshots.id, versionId)));
  if (!row) throw new AppError('not_found', 'この版は、もう残っていません');
  const [version] = await withNames(db, [row]);
  return { ...(version as NoteVersion), facts: readFacts(row.state), markdown: row.markdown };
}

/** 前の版の内容で、新しく書き直す。戻す前の内容も、履歴に残る。 */
export async function restoreVersion(
  db: Database,
  project: ProjectSummary,
  userId: string,
  noteId: string,
  versionId: string,
): Promise<void> {
  const { facts, markdown } = await getVersion(db, project, noteId, versionId);
  await indexNote(db, noteId);
  await closeVersion(db, noteId);
  await editNote(
    db,
    noteId,
    userId,
    () => $setLines(parseMarkdown(markdown)),
    (store) => store.replace(facts),
  );
}

async function withNames(db: Queryable, rows: Row[]): Promise<NoteVersion[]> {
  const ids = [...new Set(rows.flatMap((row) => row.userIds))];
  const people = ids.length
    ? await db
        .select({ id: users.id, name: users.displayName })
        .from(users)
        .where(inArray(users.id, ids))
    : [];
  const names = new Map(people.map((person) => [person.id, person.name]));
  return rows.map(({ id, savedAt, userIds, withAi }) => {
    // 退会した人が何人いても、1つにまとめる。
    const authors = new Set(userIds.map((userId) => names.get(userId) ?? WITHDRAWN_NAME));
    return {
      id,
      savedAt: savedAt.toISOString(),
      names: [...authors, ...(withAi ? [AI_NAME] : [])],
    };
  });
}
