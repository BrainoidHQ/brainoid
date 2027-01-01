import {
  type NoteSummary,
  noteKey,
  noteTitleSchema,
  PAGE_CLASS,
  PAGE_URL,
  type ProjectSummary,
  readDayTitle,
  type SavedPage,
  type SavePage,
  TASKS_TITLE,
} from '@brainoid/contract';
import {
  pageKey,
  parseMarkdown,
  readPageUrl,
  sharedHost,
  siteOf,
  toPageTitle,
} from '@brainoid/document';
import { $appendLines } from '@brainoid/document/server';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Database, Queryable } from '../db/client.ts';
import { noteProperties, notes } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { timed } from '../limits/work.ts';
import { withAccess } from '../projects/access.ts';
import { editHeld, editNote } from './edit.ts';
import { indexNote } from './indexing.ts';
import {
  contains,
  findNoteByTitle,
  getNote,
  inProject,
  insertNote,
  summaryColumns,
  toSummary,
} from './notes.ts';
import { addPresetClass, listPresetClasses } from './preset-classes.ts';

/**
 * 読んでいるWebのページを、「Web記事」のノートとして保存する。
 *
 * ページの本文は写さない。ページを読みに行くこともしないので、どのページを読んでいるかは、相手に伝わらない。
 * ふつうのノートを、本人が書いたのと同じに作る。型や欄をあとから変えても、URLの欄があれば、同じページだとわかる。
 */

/** このページを、もう保存してあるノート。いくつかあれば、最初のもの。 */
export async function findPage(
  db: Queryable,
  project: ProjectSummary,
  address: string,
): Promise<NoteSummary | null> {
  const url = readPageUrl(address);
  if (!url) return null;
  // 同じページでもURLの書き方は少しずつ違うので、同じサイトのものを集めてから、形をそろえて比べる。
  const rows = await db
    .select({ ...summaryColumns, values: noteProperties.values })
    .from(noteProperties)
    .innerJoin(notes, eq(notes.id, noteProperties.noteId))
    .where(
      and(
        inProject(project),
        eq(noteProperties.nameKey, noteKey(PAGE_URL)),
        sql`array_to_string(${noteProperties.values}, ' ') ilike ${contains(sharedHost(url))}`,
      ),
    )
    .orderBy(asc(notes.createdAt), asc(notes.id));
  const key = pageKey(url);
  const found = rows.find(({ values }) => values.some((value) => pageKey(value) === key));
  if (!found) return null;
  const { values: _, ...note } = found;
  return toSummary(note);
}

/** 保存する。同じページのノートがあれば、新しく作らずに、「ひとこと」だけを足す。 */
export async function savePage(
  db: Database,
  project: ProjectSummary,
  userId: string,
  { url: address, title: shown, memo }: SavePage,
): Promise<SavedPage> {
  const url = readPageUrl(address);
  if (!url) {
    throw new AppError('bad_request', 'URLは「https://」か「http://」で始まるものを入れてください');
  }
  const lines = memo ? timed(() => parseMarkdown(memo)) : [];
  const known = await findPage(db, project, url);
  if (known) {
    if (lines.length) await editNote(db, known.id, userId, () => $appendLines(lines));
    return { note: await getNote(db, project, known.id), isNew: false };
  }
  const title = noteTitleSchema.safeParse(toPageTitle(shown));
  if (!title.success) {
    throw new AppError('bad_request', title.error.issues[0]?.message ?? 'このタイトルは使えません');
  }
  const type = await preparePageClass(db, project, userId);
  const noteId = await withAccess(db, project, userId, async (tx) => {
    const { id } = await insertPage(tx, project, userId, title.data, siteOf(url));
    await editHeld(
      tx,
      id,
      userId,
      () => $appendLines(lines),
      (facts) => {
        facts.setType(type);
        facts.add(PAGE_URL, [url]);
      },
    );
    return id;
  });
  await indexNote(db, noteId);
  return { note: await getNote(db, project, noteId), isNew: true };
}

/** 型の名前。まだ使っていなければクラスのノートを作り、名前を変えてあれば、いまの名前にする。 */
async function preparePageClass(
  db: Database,
  project: ProjectSummary,
  userId: string,
): Promise<string> {
  const unused = await listPresetClasses(db, project);
  if (unused.includes(PAGE_CLASS)) await addPresetClass(db, project, userId, PAGE_CLASS);
  return (await findNoteByTitle(db, project, PAGE_CLASS))?.title ?? PAGE_CLASS;
}

/** ほかのノートとタイトルが重なったら、後ろにサイトの名前を付ける。 */
async function insertPage(
  tx: Queryable,
  project: ProjectSummary,
  userId: string,
  title: string,
  site: string,
): Promise<NoteSummary> {
  const name = site.slice(0, 50);
  for (let n = isReserved(title) ? 1 : 0; ; n++) {
    const suffix = n === 0 ? '' : n === 1 ? `（${name}）` : `（${name} ${n}）`;
    const candidate = toPageTitle(title, suffix);
    // 改名したノートの、前の名前も使わない。その名前で書いたリンクが、こちらへ来てしまう。
    if (await findNoteByTitle(tx, project, candidate)) continue;
    const created = await insertNote(tx, project, userId, candidate);
    if (created) return created;
  }
}

/** 今日のノートや「やること」の場所を、たまたま同じ題名のページでふさがない。 */
const isReserved = (title: string) =>
  readDayTitle(title) !== null || noteKey(title) === noteKey(TASKS_TITLE);
