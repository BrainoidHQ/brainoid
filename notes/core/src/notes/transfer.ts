import { usernamesOf } from '@brainoid/account-core';
import { type Drive, listProjectFiles, type StoredFile } from '@brainoid/drive-core';
import {
  type ImportNotes,
  type ImportResult,
  MAX_NOTE_BYTES,
  NO_FACTS,
  noteKey,
  type ProjectSummary,
} from '@brainoid/notes-contract';
import {
  conceptType,
  type FindFile,
  formatIndexFile,
  formatNoteFile,
  type IndexEntry,
  noteFileName,
  parseMarkdown,
  takeFacts,
  type Writer,
  withoutTaken,
} from '@brainoid/notes-document';
import { createDocument, leastSizeOf } from '@brainoid/notes-document/server';
import type { Database, Queryable } from '@brainoid/shared-server';
import { AppError, asNow, log, timed } from '@brainoid/shared-server';
import { and, asc, desc, eq, gt, isNotNull, isNull, notExists, or, sql } from 'drizzle-orm';
import { strToU8, Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import { withAccess } from '../projects/access.ts';
import { noteNotFound } from '../projects/missing.ts';
import { getProject } from '../projects/projects.ts';
import { agentRuns, noteAliases, noteSnapshots, notes, noteUpdates } from '../schema.ts';
import { isOpenableBy } from './content.ts';
import { indexNote } from './indexing.ts';
import { getNote, inProject } from './notes.ts';

/** 1つのノートに入れられる、行と、行の中の部分（リンクや太字など）の、おおよその数。 */
const IMPORT_PIECES_MAX = 30_000;

/**
 * Markdownのノートをまとめて入れる。すでにあるノートには手を付けない。
 * 同じファイルを2回入れても、2回目は何も増えない。本文に「著者:: …」と書かれた行は、欄に入れる。
 * 途中で書ける量がなくなったら、そこで止まる。入れ終えたノートは残り、明日、同じファイルで続けられる。
 */
export async function importNotes(
  db: Database,
  project: ProjectSummary,
  userId: string,
  input: ImportNotes['notes'],
  /** 1つ入れる前に呼ぶ。もう書けなければ、例外にする。 */
  requireRoom: () => Promise<void> = async () => {},
): Promise<ImportResult> {
  const result: ImportResult = { created: 0, skipped: [], tooLong: [] };
  for (const note of input) {
    await requireRoom();
    const kind = note.kind ?? 'note';
    const state = timed(() => {
      // 作り終えてから大きさを測ると、細かい行ばかりの長いノートで、メモリが足りなくなる。
      if (note.markdown.split(/[\n[*`~]/).length > IMPORT_PIECES_MAX) return null;
      const lines = parseMarkdown(note.markdown);
      const found = takeFacts(lines, note.facts);
      const rest = withoutTaken(lines, found);
      return leastSizeOf(rest) > MAX_NOTE_BYTES ? null : createDocument(rest, found.facts);
    });
    if (!state || state.length > MAX_NOTE_BYTES) {
      result.tooLong.push(note.title);
      continue;
    }
    const noteId = await withAccess(db, project, userId, async (tx) => {
      const updatedAt = note.updatedAt ? new Date(note.updatedAt) : new Date();
      const [created] = await tx
        .insert(notes)
        .values({
          projectId: project.id,
          title: note.title,
          titleKey: noteKey(note.title),
          kind,
          lastSeq: 1,
          createdBy: userId,
          isImported: true,
          createdAt: note.createdAt ? new Date(note.createdAt) : updatedAt,
          updatedAt,
        })
        .onConflictDoNothing()
        .returning({ id: notes.id });
      if (!created) return null;
      await tx.insert(noteUpdates).values({ noteId: created.id, seq: 1, update: state, userId });
      return created.id;
    });
    if (noteId) {
      await indexNote(db, noteId, true);
      result.created++;
    } else {
      result.skipped.push(note.title);
    }
  }
  return result;
}

/** 1つのノートを、OKFの形のMarkdownにする。そのまま取り込み直せる。 */
export async function exportNote(
  db: Database,
  project: ProjectSummary,
  userId: string,
  noteId: string,
): Promise<string> {
  await getNote(db, project, noteId);
  await indexNote(db, noteId);
  const note = await readLatest(db, userId, noteId);
  if (!note) throw noteNotFound();
  // ほかのノートも、同じ場所に、それぞれの名前で保存されているものとしてつなぐ。
  return timed(() => formatNoteFile(note, (title) => ({ title, file: noteFileName(title) })));
}

/** 写しにある、いまの内容と、それを書いた人。ノートが消えているか、読む人がもう参加者でなければnull。 */
async function readLatest(db: Queryable, readerId: string, noteId: string) {
  const isWritten = or(isNotNull(noteUpdates.userId), isNotNull(noteUpdates.runId));
  const [row] = await db
    .select({
      title: notes.title,
      kind: notes.kind,
      excerpt: notes.excerpt,
      isProvisional: notes.isProvisional,
      updatedAt: notes.updatedAt,
      facts: noteSnapshots.facts,
      markdown: noteSnapshots.markdown,
      userIds: noteSnapshots.userIds,
      withAi: noteSnapshots.withAi,
      /** 取り込んだまま、だれも書き足していない。 */
      isAsImported: sql<boolean>`${notes.isImported} and ${notExists(
        db
          .select({ seq: noteUpdates.seq })
          .from(noteUpdates)
          .where(and(eq(noteUpdates.noteId, notes.id), gt(noteUpdates.seq, 1), isWritten)),
      )}`,
    })
    .from(notes)
    .leftJoin(noteSnapshots, eq(noteSnapshots.noteId, notes.id))
    .where(and(eq(notes.id, noteId), isNull(notes.deletedAt), isOpenableBy(readerId)))
    .orderBy(desc(noteSnapshots.seq))
    .limit(1);
  if (!row) return null;
  const { facts, markdown, userIds, withAi, isAsImported, ...note } = row;
  const userId = userIds?.at(-1);
  let writer: Writer | null = null;
  if (isAsImported) writer = { kind: 'import' };
  // 人とAIが続けて書いた版もある。人だけが書いたものと取り違えないように、AIを先に見る。
  else if (withAi) writer = { kind: 'ai', model: (await lastModel(db, noteId)) ?? 'ai' };
  else if (userId) {
    const [username] = (await usernamesOf(db, [userId])).get(userId) ?? [];
    writer = { kind: 'human', username: username ?? 'unknown' };
  }
  return { ...note, facts: facts ?? NO_FACTS, markdown: markdown ?? '', writer };
}

/** 最後に書いたAIのモデル。 */
async function lastModel(db: Queryable, noteId: string): Promise<string | null> {
  const [run] = await db
    .select({ model: agentRuns.model })
    .from(noteUpdates)
    .innerJoin(agentRuns, eq(agentRuns.id, noteUpdates.runId))
    .where(eq(noteUpdates.noteId, noteId))
    .orderBy(desc(noteUpdates.seq))
    .limit(1);
  return run?.model ?? null;
}

/** zipの決まりで、これより大きいものは、ふつうの形では作れない（4GB）。ノートの分を空けておく。 */
const IMAGES_MAX_BYTES = 3.5 * 1024 ** 3;

/**
 * すべてのノートと、入れた画像を、OKFの形の1つのzipにして、作りながら送る。多くても、メモリには溜めない。
 * ノートの後に、すべてのノートの一覧（index.md）と、画像（files/）を足す。
 * 送っている間に、読む人が外されたら、そこで打ち切る。
 */
export async function exportProject(
  { db, drive }: { db: Database; drive: Drive | null },
  project: ProjectSummary,
  userId: string,
  /** 送り終えるか、相手が切ったときに呼ぶ。 */
  onEnd: () => void,
): Promise<ReadableStream<Uint8Array>> {
  const images = nameImages(await listProjectFiles(db, project.id, 'images'));
  if (images.reduce((sum, { file }) => sum + file.size, 0) > IMAGES_MAX_BYTES) {
    onEnd();
    throw new AppError(
      'too_large',
      '画像が多すぎるため、1つのzipにまとめられません。不要な画像をごみ箱に入れてから、もう一度試してください',
    );
  }
  const pathOf = new Map(images.map(({ file, path }) => [file.id, path]));
  const findStored = (id: string) => pathOf.get(id) ?? null;
  let files: ProjectFiles | null = null;
  let done = 0;
  let image: { entry: ZipPassThrough; reader: ReadableStreamDefaultReader<Uint8Array> } | null =
    null;
  const entries: (IndexEntry & { updatedAt: Date })[] = [];
  let zip: Zip;
  const add = (name: string, text: string, updatedAt: Date) => {
    const file = new ZipDeflate(name, { level: 6 });
    file.mtime = inZip(updatedAt);
    zip.add(file);
    file.push(strToU8(text), true);
  };
  /** 次の画像を送り始める。もうなければfalse。 */
  const openImage = async (): Promise<boolean> => {
    for (let next = images.shift(); drive && next; next = images.shift()) {
      await getProject(db, userId, project.slug);
      const { file, path } = next;
      const body = await drive.read(file).catch((err: unknown) => {
        // 書き出している間に消された画像は飛ばす。
        log.warn({ err, fileId: file.id }, '画像を書き出せませんでした');
        return null;
      });
      if (!body) continue;
      const entry = new ZipPassThrough(path);
      entry.mtime = inZip(file.createdAt);
      zip.add(entry);
      image = { entry, reader: body.getReader() };
      return true;
    }
    return false;
  };
  const sendImages = async () => {
    if (!image && !(await openImage())) return zip.end();
    if (!image) return;
    const { done: isLast, value } = await image.reader.read();
    image.entry.push(value ?? new Uint8Array(), isLast);
    if (isLast) image = null;
  };
  // 作るのは、呼び終えてから、読まれるたびに少しずつになる。
  const withPayer = asNow();
  let isNotesDone = false;
  const pull = async () => {
    if (isNotesDone) return sendImages();
    files ??= await nameFiles(db, project);
    const { ids, names, find } = files;
    // 何も送らずに終えると、続きを読んでもらえない。送れるものが見つかるまで進む。
    for (let added = 0; done < ids.length && added < 50; ) {
      const id = ids[done++] as string;
      await indexNote(db, id);
      const note = await readLatest(db, userId, id);
      const file = names.get(id);
      if (!note || !file) {
        // 書き出している間に消されたノートは飛ばす。読む人が外されたのなら、ここで例外になる。
        await getProject(db, userId, project.slug);
        continue;
      }
      added++;
      const { title, kind, facts, excerpt, updatedAt } = note;
      add(
        file,
        timed(() => formatNoteFile(note, find, findStored)),
        updatedAt,
      );
      const written = facts.properties.find(({ name }) => name === 'description')?.values[0];
      const type = conceptType(kind, facts);
      entries.push({ type, title, file, description: written ?? excerpt, updatedAt });
    }
    if (done < ids.length) return;
    entries.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    add(
      'index.md',
      timed(() => formatIndexFile(project.name, entries, find)),
      new Date(),
    );
    isNotesDone = true;
  };
  return new ReadableStream<Uint8Array>({
    start(controller) {
      zip = new Zip((error, chunk, final) => {
        if (error) {
          onEnd();
          return controller.error(error);
        }
        controller.enqueue(chunk);
        if (!final) return;
        onEnd();
        controller.close();
      });
    },
    cancel: async (reason) => {
      onEnd();
      await image?.reader.cancel(reason);
    },
    pull: () =>
      withPayer(pull).catch((error: unknown) => {
        onEnd();
        throw error;
      }),
  });
}

/** 画像を、入れたときの名前で置く場所。同じ名前になったら、番号を付ける。 */
function nameImages(files: readonly StoredFile[]): { file: StoredFile; path: string }[] {
  const used = new Set<string>();
  return files.map((file) => {
    const base = noteFileName(file.name.replace(/\.[^.]*$/, '')).replace(/\.md$/, '');
    const extension = file.type.replace(/^image\//, '').replace('jpeg', 'jpg');
    let path = `files/${base}.${extension}`;
    for (let n = 2; used.has(path.toLowerCase()); n++) path = `files/${base} (${n}).${extension}`;
    used.add(path.toLowerCase());
    return { file, path };
  });
}

/** zipに書ける日付は、1980年から2099年まで。取り込んだノートには、その外の日付のものもある。 */
const FIRST_DAY = Date.UTC(1980, 0, 2);
const LAST_DAY = Date.UTC(2099, 11, 30);
const inZip = (at: Date) => new Date(Math.min(Math.max(at.getTime(), FIRST_DAY), LAST_DAY));

interface ProjectFiles {
  ids: string[];
  /** ノートのIDから、ファイルの名前。 */
  names: Map<string, string>;
  find: FindFile;
}

/** どのノートを、どのファイルにするかを先に決める。まだ書き出していないノートへのリンクも書けるように。 */
async function nameFiles(db: Queryable, project: ProjectSummary): Promise<ProjectFiles> {
  const rows = await db
    .select({ id: notes.id, title: notes.title, titleKey: notes.titleKey })
    .from(notes)
    .where(inProject(project))
    .orderBy(asc(notes.id));
  const aliases = await db
    .select({ aliasKey: noteAliases.aliasKey, noteId: noteAliases.noteId })
    .from(noteAliases)
    .where(eq(noteAliases.projectId, project.id));

  const used = new Set<string>();
  /** 同じ名前になったら、番号を付ける。 */
  const toFile = (title: string) => {
    const name = noteFileName(title);
    let file = name;
    for (let n = 2; used.has(file.toLowerCase()); n++) file = name.replace(/\.md$/, ` (${n}).md`);
    used.add(file.toLowerCase());
    return { title, file };
  };
  const byId = new Map(rows.map(({ id, title }) => [id, toFile(title)]));
  const byKey = new Map<string, ReturnType<FindFile>>();
  for (const { aliasKey, noteId } of aliases) {
    const renamed = byId.get(noteId);
    if (renamed) byKey.set(aliasKey, renamed);
  }
  // 前の名前を、いまはほかのノートが使っていれば、そちらにつなぐ。
  for (const { id, titleKey } of rows) byKey.set(titleKey, byId.get(id) as ReturnType<FindFile>);
  return {
    ids: rows.map(({ id }) => id),
    names: new Map([...byId].map(([id, { file }]) => [id, file])),
    // まだないノートにも、ほかのノートのファイルに着いてしまわないように、別の名前を決めておく。
    find: (title) => {
      const key = noteKey(title);
      const found = byKey.get(key) ?? toFile(title);
      byKey.set(key, found);
      return found;
    },
  };
}
