import { isDeepStrictEqual } from 'node:util';
import { recordWriting } from '@brainoid/account-core';
import {
  isTypeRelation,
  NO_FACTS,
  type NoteFacts,
  type NoteKind,
  noteKey,
  TYPE_NAME,
} from '@brainoid/notes-contract';
import {
  CELL_BREAK,
  fileIdOf,
  formatMarkdown,
  isShowable,
  type Line,
  lineText,
  linkedTitles,
  maskedLine,
  readImage,
  scanReferences,
  withFacts,
} from '@brainoid/notes-document';
import { type Bytes, readDocument, takeDocumentWarnings } from '@brainoid/notes-document/server';
import type { Database, Queryable } from '@brainoid/shared-server';
import { log, timed } from '@brainoid/shared-server';
import { and, asc, desc, eq, exists, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { publish } from '../bus.ts';
import {
  links,
  noteFiles,
  noteProperties,
  noteSearch,
  noteSnapshots,
  notes,
  noteTasks,
  noteUpdates,
} from '../schema.ts';
import { type PropertyChange, recordArrival, recordChanges } from './arrivals.ts';
import { holdNote, loadDocument } from './content.ts';
import { foldText, gramsOf } from './folding.ts';
import { keepNotes } from './keeping.ts';
import { type FoundTask, findTasks, placesOf } from './task-lines.ts';
import { protectTouched, scheduleTidying, TYPE_KEY } from './tidied-records.ts';

/** 欄と本文から作る写し：一覧の書き出し、リンク、プロパティ、やること、検索、履歴の版。いつでも作り直せる。 */

const EXCERPT_LENGTH = 120;
/** この間の編集は、履歴では1つの版にまとめる。 */
const VERSION_WINDOW_MS = 10 * 60 * 1000;

/**
 * 写しを、いまの本文に合わせる。途中で落ちても本文は無事で、
 * 次の回か、毎分の見回りが追いつく。
 */
export async function indexNote(
  db: Database,
  noteId: string,
  /** まとめて取り込んだノートでは、エージェントを働かせない。一度に、費用の上限まで使ってしまう。 */
  isImported = false,
): Promise<void> {
  await db.transaction(async (tx) => {
    const note = await holdNote(tx, noteId);
    if (!note) return;
    const [search] = await tx
      .select({ seq: noteSearch.seq, tasksSeq: noteSearch.tasksSeq })
      .from(noteSearch)
      .where(eq(noteSearch.noteId, noteId));
    const reached = Math.min(note.indexedSeq, search?.seq ?? -1, search?.tasksSeq ?? -1);
    if (reached >= note.lastSeq) return;

    let facts: NoteFacts = NO_FACTS;
    let lines: Line[] = [];
    let isByHuman = false;
    let isRewritten = false;
    if (note.lastSeq > 0) {
      const { document, seq } = await loadDocument(tx, noteId);
      const read = timed(() => {
        const state = document.encode();
        const lines = readDocument(state);
        return { state, facts: document.facts(), lines, markdown: formatMarkdown(lines) };
      });
      document.destroy();
      ({ facts, lines } = read);
      for (const warning of takeDocumentWarnings()) {
        log.warn({ noteId, warning }, '本文を読むときの警告');
      }
      const version = await saveVersion(tx, noteId, seq, read);
      ({ isByHuman, isRewritten } = version);
    }
    const { added, typeBefore, newType } = await saveLinks(
      tx,
      note,
      timed(() => findLinks(facts, lines, note.kind)),
    );
    const changes = await saveProperties(tx, note, facts);
    if (isByHuman) await keepTouched(tx, note, added);
    const erased = changes.filter(({ before, after }) => before.length && !after.length);
    await protectTouched(tx, noteId, facts, [
      ...(isByHuman ? erased.map(({ nameKey }) => nameKey) : []),
      ...(isByHuman && typeBefore !== null && facts.type === null ? [TYPE_KEY] : []),
    ]);
    // AIが付けた型や、AIが入れた値では働かせない。エージェントが、互いを動かし続けないように。
    if (isByHuman && !isImported) {
      if (newType !== null) await recordArrival(tx, note, newType);
      const isEdited = isRewritten || newType !== null || changes.length > 0;
      if (isEdited && facts.type !== null) {
        await recordChanges(tx, note, noteKey(facts.type), changes);
      }
      if (isRewritten || newType !== null) await scheduleTidying(tx, noteId);
    }
    await saveFiles(
      tx,
      noteId,
      timed(() => findFilesIn(facts, lines)),
    );
    await saveSearch(tx, note, note.lastSeq, bodyText(withFacts(withoutImages(facts), lines)));
    await saveTasks(
      tx,
      note,
      timed(() => findTasks(lines)),
    );
    await tx
      .update(notes)
      .set({
        excerpt: excerptOf(lines) || excerptOf(withFacts(withoutImages(facts), [])),
        image: firstImage(lines),
        indexedSeq: note.lastSeq,
      })
      .where(eq(notes.id, noteId));
  });
}

/** 今の版をここで区切る。続けて書いても、10分以内だからと同じ版にまとめられない。 */
export async function closeVersion(db: Queryable, noteId: string): Promise<void> {
  const [latest] = await db
    .select({ id: noteSnapshots.id })
    .from(noteSnapshots)
    .where(eq(noteSnapshots.noteId, noteId))
    .orderBy(desc(noteSnapshots.seq))
    .limit(1);
  if (!latest) return;
  await db
    .update(noteSnapshots)
    .set({ startedAt: new Date(0) })
    .where(eq(noteSnapshots.id, latest.id));
}

/** 履歴に残す。この回に、人が書いた分があるかと、本文の文字が変わったかを返す。 */
async function saveVersion(
  tx: Queryable,
  noteId: string,
  seq: number,
  { state, facts, markdown }: { state: Bytes; facts: NoteFacts; markdown: string },
): Promise<{ isByHuman: boolean; isRewritten: boolean }> {
  const [latest] = await tx
    .select()
    .from(noteSnapshots)
    .where(eq(noteSnapshots.noteId, noteId))
    .orderBy(desc(noteSnapshots.seq))
    .limit(1);
  // 写しの作り方が変わって作り直すときは、本文は変わっていない。
  if (latest?.seq === seq) return { isByHuman: false, isRewritten: false };
  const byAi = sql<boolean>`${noteUpdates.runId} is not null`;
  const authors = await tx
    .select({
      userId: noteUpdates.userId,
      byAi,
      bytes: sql`sum(octet_length(${noteUpdates.update}))`.mapWith(Number),
    })
    .from(noteUpdates)
    .where(and(eq(noteUpdates.noteId, noteId), gt(noteUpdates.seq, latest?.seq ?? 0)))
    .groupBy(noteUpdates.userId, byAi);
  const userIds = [...new Set(authors.flatMap(({ userId }) => userId ?? []))];
  const withAi = authors.some(({ byAi }) => byAi);
  const isSameText = latest?.markdown === markdown && isDeepStrictEqual(latest.facts, facts);
  if (latest && isSameText && !userIds.length && !withAi) {
    // 本文の形式を移しただけなら、履歴には何も足さない。
    await tx.update(noteSnapshots).set({ seq, state }).where(eq(noteSnapshots.id, latest.id));
    return { isByHuman: false, isRewritten: false };
  }
  const isSameVersion = latest && Date.now() - latest.startedAt.getTime() < VERSION_WINDOW_MS;
  // 版が増えると、1文字の編集でも、本文の全体がもう1つ残る。
  const kept = isSameVersion ? 0 : state.length + Buffer.byteLength(markdown);
  const written = new Map(userIds.map((userId) => [userId, kept]));
  for (const { userId, bytes } of authors) {
    if (userId) written.set(userId, (written.get(userId) ?? 0) + bytes);
  }
  await recordWriting(tx, written);
  if (isSameVersion) {
    const merged = [...new Set([...latest.userIds, ...userIds])];
    await tx
      .update(noteSnapshots)
      .set({
        seq,
        state,
        facts,
        markdown,
        userIds: merged,
        withAi: withAi || latest.withAi,
        savedAt: new Date(),
      })
      .where(eq(noteSnapshots.id, latest.id));
  } else {
    await tx.insert(noteSnapshots).values({ noteId, seq, state, facts, markdown, userIds, withAi });
  }
  const textOf = (written = '') => written.replace(/\s+/g, '');
  return {
    isByHuman: userIds.length > 0,
    isRewritten: textOf(latest?.markdown) !== textOf(markdown),
  };
}

/**
 * 人が編集したノートと、人がリンクを足した先のノートを、「仮」から通常のノートにする。
 * AIが書いたリンクや、もとからあったリンクでは、通常にならない。
 */
async function keepTouched(tx: Queryable, note: NoteRow, added: FoundLink[]): Promise<void> {
  const keys = [...new Set(added.map((link) => link.targetKey))];
  const linked = keys.length
    ? and(eq(notes.projectId, note.projectId), inArray(notes.titleKey, keys))
    : undefined;
  await keepNotes(tx, or(eq(notes.id, note.id), linked));
}

// ---- リンク ----

export interface FoundLink {
  targetKey: string;
  relationKey: string;
  targetTitle: string;
  relationName: string;
  position: number;
  isDefinition: boolean;
}

/** 欄と本文にある、同じプロジェクトのノートへのリンク。 */
export function findLinks(
  { type, properties }: NoteFacts,
  lines: readonly Line[],
  kind: NoteKind = 'note',
): FoundLink[] {
  const found = new Map<string, FoundLink>();
  const add = (titles: readonly string[], relationName: string, isDefinition = false) => {
    const relationKey = noteKey(relationName);
    for (const targetTitle of titles) {
      const targetKey = noteKey(targetTitle);
      const id = JSON.stringify([targetKey, relationKey]);
      if (found.has(id)) continue;
      const position = found.size;
      const names = { targetKey, relationKey, targetTitle, relationName };
      found.set(id, { ...names, position, isDefinition });
    }
  };
  if (type !== null) add([type], TYPE_NAME);
  for (const { name, values } of properties) {
    add(values.flatMap(linkedTitles), name, kind === 'class');
  }
  for (const line of lines) add(linkedTitles(maskedLine(line)), '');
  return [...found.values()];
}

type NoteRow = typeof notes.$inferSelect;

/** リンクを入れ替え、この回に増えた分と、前の型と、この回に付いた型を返す。 */
async function saveLinks(
  tx: Queryable,
  note: NoteRow,
  found: FoundLink[],
): Promise<{ added: FoundLink[]; typeBefore: string | null; newType: string | null }> {
  const before = await tx.delete(links).where(eq(links.sourceId, note.id)).returning();
  if (found.length) {
    await tx
      .insert(links)
      .values(found.map((link) => ({ ...link, sourceId: note.id, projectId: note.projectId })));
  }
  const describe = (list: readonly Omit<FoundLink, 'position'>[]) =>
    JSON.stringify(
      list.map((link) => [link.targetKey, link.relationKey, link.isDefinition]).sort(),
    );
  if (describe(before) !== describe(found)) {
    await announceLinks(tx, note.projectId, [...before, ...found], note.titleKey);
  }
  const known = new Set(before.map((link) => link.targetKey));
  const typeOf = (list: readonly { relationKey: string; targetKey: string }[]) =>
    list.find((link) => isTypeRelation(link.relationKey))?.targetKey ?? null;
  const type = typeOf(found);
  const typeBefore = typeOf(before);
  return {
    added: found.filter((link) => !known.has(link.targetKey)),
    typeBefore,
    newType: type === typeBefore ? null : type,
  };
}

/** 欄の写しを入れ替え、値が変わった欄を返す。 */
async function saveProperties(
  tx: Queryable,
  note: NoteRow,
  { type, properties }: NoteFacts,
): Promise<PropertyChange[]> {
  const rows = properties.map(({ name, values }, position) => ({
    noteId: note.id,
    nameKey: noteKey(name),
    name,
    values,
    position,
  }));
  const before = await tx
    .delete(noteProperties)
    .where(eq(noteProperties.noteId, note.id))
    .returning();
  if (rows.length) await tx.insert(noteProperties).values(rows);
  const describe = (list: readonly { position: number; name: string; values: string[] }[]) =>
    JSON.stringify(
      list.toSorted((a, b) => a.position - b.position).map(({ name, values }) => [name, values]),
    );
  if (describe(before) === describe(rows)) return [];
  // 型のノートの一覧では、値が列に並ぶ。クラスのノートでは、その列が決まる。
  if (type !== null) await announceLinks(tx, note.projectId, [], noteKey(type));
  if (note.kind === 'class') await announceLinks(tx, note.projectId, [], note.titleKey);

  const valuesIn = (list: readonly { nameKey: string; values: string[] }[], key: string) =>
    list.find(({ nameKey }) => nameKey === key)?.values ?? [];
  const keys = new Set([...before, ...rows].map(({ nameKey }) => nameKey));
  return [...keys]
    .map((nameKey) => ({
      nameKey,
      before: valuesIn(before, nameKey),
      after: valuesIn(rows, nameKey),
    }))
    .filter((change) => JSON.stringify(change.before) !== JSON.stringify(change.after));
}

/** このノートがつながっている先の、関連ノート欄を開いている人に知らせる。 */
export async function announceNote(tx: Queryable, note: { id: string; projectId: string }) {
  const found = await tx.select().from(links).where(eq(links.sourceId, note.id));
  const tasks = await tx.select().from(noteTasks).where(eq(noteTasks.noteId, note.id));
  await announceLinks(tx, note.projectId, found, ...placesOf(tasks));
}

const KEYS_PER_MESSAGE = 20;
async function announceLinks(
  tx: Queryable,
  projectId: string,
  changed: readonly { targetKey: string; relationKey: string }[],
  ...others: string[]
): Promise<void> {
  const targets = changed.flatMap((link) => [link.targetKey, link.relationKey]);
  const keys = [...new Set([...targets, ...others])].filter(Boolean);
  // 知らせは1つ8000バイトまで。長いタイトルでも収まる数に分ける。
  for (let n = 0; n < keys.length; n += KEYS_PER_MESSAGE) {
    await publish(tx, { type: 'links', projectId, keys: keys.slice(n, n + KEYS_PER_MESSAGE) });
  }
}

// ---- 入れた画像 ----

/** 欄と本文にある、入れた画像の番号と、それを画像として見せているか。 */
function findFilesIn({ properties }: NoteFacts, lines: readonly Line[]): Map<string, boolean> {
  const found = new Map<string, boolean>();
  const texts = [...properties.flatMap(({ values }) => values), ...lines.map(maskedLine)];
  for (const { target } of texts.flatMap(scanReferences)) {
    if (target.kind !== 'image' && target.kind !== 'url') continue;
    const fileId = fileIdOf(target.url);
    if (fileId) found.set(fileId, target.kind === 'image' || found.get(fileId) === true);
  }
  return found;
}

async function saveFiles(
  tx: Queryable,
  noteId: string,
  found: ReadonlyMap<string, boolean>,
): Promise<void> {
  await tx.delete(noteFiles).where(eq(noteFiles.noteId, noteId));
  const rows = [...found].map(([fileId, isShown]) => ({ noteId, fileId, isShown }));
  if (rows.length) await tx.insert(noteFiles).values(rows);
}

// ---- やること ----

/** やることの写しを入れ替え、増えたか減った行が並ぶところに知らせる。saveSearchの後に呼ぶ。 */
async function saveTasks(tx: Queryable, note: NoteRow, found: FoundTask[]): Promise<void> {
  const before = await tx.delete(noteTasks).where(eq(noteTasks.noteId, note.id)).returning();
  if (found.length) {
    await tx
      .insert(noteTasks)
      .values(found.map((task) => ({ ...task, noteId: note.id, projectId: note.projectId })));
  }
  await tx.update(noteSearch).set({ tasksSeq: note.lastSeq }).where(eq(noteSearch.noteId, note.id));
  // 同じ印なら、文字も、日付も、頼んだ人も同じ。
  const marksOf = (list: readonly { mark: string }[]) => new Set(list.map(({ mark }) => mark));
  const [old, now] = [marksOf(before), marksOf(found)];
  const changed = [
    ...before.filter(({ mark }) => !now.has(mark)),
    ...found.filter(({ mark }) => !old.has(mark)),
  ];
  await announceLinks(tx, note.projectId, [], ...placesOf(changed));
}

// ---- 検索 ----

export async function saveSearch(
  tx: Queryable,
  note: { id: string; projectId: string; title: string },
  seq: number,
  body: string,
): Promise<void> {
  const folded = `${foldText(note.title)}\n${foldText(body)}`;
  const values = { seq, body, folded, grams: gramsOf(note.projectId, folded) };
  await tx
    .insert(noteSearch)
    .values({ noteId: note.id, ...values })
    .onConflictDoUpdate({ target: noteSearch.noteId, set: values });
}

/** 表の行は、セルの文字を空白でつなぐ。 */
const readableText = (line: Line) => lineText(line).replaceAll(CELL_BREAK, ' ');

/** 画面で読めるとおりの文字。URLも探せるように、リンクの文字の後ろに残す。 */
const bodyText = (lines: readonly Line[]): string =>
  lines
    .map((line) =>
      readableText(line)
        .replace(/\[\[([^\]]+)\]\]/g, '$1')
        // 入れた画像の番号を探す人はいない。
        .replace(/!?\[([^\]]*)\]\(([^)]*)\)/g, (_, label: string, url: string) =>
          fileIdOf(url) ? label : `${label} ${url}`,
        )
        .trim(),
    )
    .filter(Boolean)
    .join('\n');

/** 一覧に出す書き出し。 */
export function excerptOf(lines: readonly Line[]): string {
  let excerpt = '';
  for (const line of lines) {
    // 記号、アイコン、長いURLは、一覧では読みにくいだけなので外す。
    const text = readableText(line)
      .replace(/!\[[^\]]*\]\([^)]*\)|\[\[[^\]]+\.icon\]\]/g, '')
      .replace(/\[\[([^\]]+)\]\]/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .trim();
    if (text) excerpt += (excerpt ? ' ' : '') + text;
    if (excerpt.length >= EXCERPT_LENGTH) break;
  }
  return [...excerpt].slice(0, EXCERPT_LENGTH).join('');
}

/** 画像だけの欄は、一覧に出しても読めないので、書き出しにも検索にも入れない。 */
const withoutImages = ({ type, properties }: NoteFacts): NoteFacts => ({
  type,
  properties: properties.filter(({ values }) => !values.length || !values.every(readImage)),
});

function firstImage(lines: readonly Line[]): string | null {
  for (const line of lines) {
    for (const { target } of scanReferences(maskedLine(line))) {
      if (target.kind === 'image' && isShowable(target.url)) return target.url;
    }
  }
  return null;
}

// ---- 遅れを取り戻す ----

/** 反映が遅れているノート。同期サーバーが止まったときの取りこぼしを拾う。 */
export async function findUnindexed(db: Queryable, olderThan: Date, limit = 50): Promise<string[]> {
  const rows = await db
    .select({ id: notes.id })
    .from(notes)
    .where(and(gt(notes.lastSeq, notes.indexedSeq), lt(notes.updatedAt, olderThan)))
    .orderBy(asc(notes.updatedAt))
    .limit(limit);
  return rows.map((row) => row.id);
}

/** 検索かやることの写しがないか、古いノート。写しの作り方が変わったときに起きる。 */
export async function findUnsearchable(db: Queryable, limit = 50): Promise<string[]> {
  const rows = await db
    .select({ id: notes.id })
    .from(notes)
    .leftJoin(noteSearch, eq(noteSearch.noteId, notes.id))
    .where(
      or(
        isNull(noteSearch.noteId),
        lt(noteSearch.seq, notes.indexedSeq),
        lt(noteSearch.tasksSeq, notes.indexedSeq),
      ),
    )
    .limit(limit);
  return rows.map((row) => row.id);
}

const OWN_NOTES_MAX = 10;
/** 大きなノートが続いても、一覧を待たせすぎない。残りは、同期サーバーが反映する。 */
const OWN_NOTES_LIMIT_MS = 5_000;

/**
 * この人が書いてまだ反映されていない分を、いま反映する。
 * 書いた直後に一覧を見ても、自分の書いたものが必ず入っているようにするため。
 */
export async function indexOwnEdits(db: Database, projectId: string, userId: string) {
  const own = db
    .select({ one: sql`1` })
    .from(noteUpdates)
    .where(
      and(
        eq(noteUpdates.noteId, notes.id),
        gt(noteUpdates.seq, notes.indexedSeq),
        eq(noteUpdates.userId, userId),
      ),
    );
  const rows = await db
    .select({ id: notes.id })
    .from(notes)
    .where(and(eq(notes.projectId, projectId), gt(notes.lastSeq, notes.indexedSeq), exists(own)))
    .orderBy(desc(notes.updatedAt))
    .limit(OWN_NOTES_MAX);
  const deadline = Date.now() + OWN_NOTES_LIMIT_MS;
  for (const { id } of rows) {
    if (Date.now() > deadline) return;
    await indexNote(db, id);
  }
}
