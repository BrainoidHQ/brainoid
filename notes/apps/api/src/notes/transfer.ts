import {
  type ImportNotes,
  type ImportResult,
  MAX_NOTE_BYTES,
  noteKey,
  type ProjectSummary,
} from '@brainoid/contract';
import { formatNoteFile, parseMarkdown, takeFacts, withoutTaken } from '@brainoid/document';
import { createDocument, readFacts } from '@brainoid/document/server';
import { and, asc, desc, eq, gt, isNull } from 'drizzle-orm';
import { strToU8, Zip, ZipDeflate } from 'fflate';
import type { Database, Queryable } from '../db/client.ts';
import { noteSnapshots, notes, noteUpdates } from '../db/schema.ts';
import { asNow, timed } from '../limits/work.ts';
import { indexNote } from './indexing.ts';
import { getNote } from './notes.ts';

/** 1つのノートに入れられる、行と、行の中の部分（リンクや太字など）の、おおよその数。 */
const IMPORT_PIECES_MAX = 30_000;

/**
 * Markdownのノートをまとめて入れる。すでにあるノートには手を付けない。
 * 同じファイルを2回入れても、2回目は何も増えない。本文に「著者:: …」と書かれた行は、欄に入れる。
 */
export async function importNotes(
  db: Database,
  project: ProjectSummary,
  userId: string,
  input: ImportNotes['notes'],
): Promise<ImportResult> {
  const result: ImportResult = { created: 0, skipped: [], tooLong: [] };
  for (const note of input) {
    const kind = note.kind ?? 'note';
    const state = timed(() => {
      // 作り終えてから大きさを測ると、細かい行ばかりの長いノートで、メモリが足りなくなる。
      if (note.markdown.split(/[\n[*`~]/).length > IMPORT_PIECES_MAX) return null;
      const lines = parseMarkdown(note.markdown);
      const found = takeFacts(lines, note.facts);
      return createDocument(withoutTaken(lines, found), found.facts);
    });
    if (!state || state.length > MAX_NOTE_BYTES) {
      result.tooLong.push(note.title);
      continue;
    }
    const noteId = await db.transaction(async (tx) => {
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

/** 1つのノートをMarkdownにする。1行目の見出しがタイトルになり、そのまま取り込み直せる。 */
export async function exportNote(
  db: Database,
  project: ProjectSummary,
  noteId: string,
): Promise<string> {
  const note = await getNote(db, project, noteId);
  await indexNote(db, noteId);
  return formatNoteFile({ ...note, ...(await readLatest(db, noteId)) });
}

async function readLatest(db: Queryable, noteId: string) {
  const [row] = await db
    .select({ state: noteSnapshots.state, markdown: noteSnapshots.markdown })
    .from(noteSnapshots)
    .where(eq(noteSnapshots.noteId, noteId))
    .orderBy(desc(noteSnapshots.seq))
    .limit(1);
  return { facts: timed(() => readFacts(row?.state ?? null)), markdown: row?.markdown ?? '' };
}

/** すべてのノートを1つのzipにして、作りながら送る。ノートが多くても、メモリに溜めない。 */
export function exportProject(
  db: Database,
  project: ProjectSummary,
  /** 送り終えるか、相手が切ったときに呼ぶ。 */
  onEnd: () => void,
): ReadableStream<Uint8Array> {
  const used = new Set<string>();
  let after = '00000000-0000-0000-0000-000000000000';
  let zip: Zip;
  // 作るのは、呼び終えてから、読まれるたびに少しずつになる。
  const withPayer = asNow();
  const pull = async () => {
    const batch = await db
      .select({ id: notes.id, title: notes.title, kind: notes.kind, updatedAt: notes.updatedAt })
      .from(notes)
      .where(and(eq(notes.projectId, project.id), isNull(notes.deletedAt), gt(notes.id, after)))
      .orderBy(asc(notes.id))
      .limit(50);
    for (const note of batch) {
      await indexNote(db, note.id);
      const file = new ZipDeflate(fileName(note.title, used), { level: 6 });
      file.mtime = note.updatedAt;
      zip.add(file);
      file.push(strToU8(formatNoteFile({ ...note, ...(await readLatest(db, note.id)) })), true);
      after = note.id;
    }
    if (batch.length < 50) zip.end();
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
    cancel: onEnd,
    pull: () => withPayer(pull),
  });
}

/** どのOSでも使えるファイル名にする。同じ名前になったら、番号を付ける。 */
function fileName(title: string, used: Set<string>): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ファイル名に使えない文字を除くため
  const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.|[. ]+$/g, '_');
  const short = [...base].slice(0, 80).join('');
  let name = `${short}.md`;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${short} (${n}).md`;
  used.add(name.toLowerCase());
  return name;
}
