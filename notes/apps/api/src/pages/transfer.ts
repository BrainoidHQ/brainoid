import {
  type ImportPages,
  type ImportResult,
  MAX_PAGE_BYTES,
  type ProjectSummary,
  pageKey,
} from '@brainoid/contract';
import { formatPageFile, parseMarkdown, takeFacts, withoutTaken } from '@brainoid/document';
import { createDocument, readFacts } from '@brainoid/document/server';
import { and, asc, desc, eq, gt, isNull } from 'drizzle-orm';
import { strToU8, Zip, ZipDeflate } from 'fflate';
import type { Database, Queryable } from '../db/client.ts';
import { pageSnapshots, pages, pageUpdates } from '../db/schema.ts';
import { asNow, timed } from '../limits/work.ts';
import { indexPage } from './indexing.ts';
import { getPage } from './pages.ts';

/** 1ページに入れられる、行と、行の中の部分（リンクや太字など）の、おおよその数。 */
const IMPORT_PIECES_MAX = 30_000;

/**
 * Markdownのページをまとめて入れる。すでにあるページには手を付けない。
 * 同じファイルを2回入れても、2回目は何も増えない。本文に「著者:: …」と書かれた行は、欄に入れる。
 */
export async function importPages(
  db: Database,
  project: ProjectSummary,
  userId: string,
  input: ImportPages['pages'],
): Promise<ImportResult> {
  const result: ImportResult = { created: 0, skipped: [], tooLong: [] };
  for (const page of input) {
    const kind = page.kind ?? 'page';
    const state = timed(() => {
      // 作り終えてから大きさを測ると、細かい行ばかりの長いページで、メモリが足りなくなる。
      if (page.markdown.split(/[\n[*`~]/).length > IMPORT_PIECES_MAX) return null;
      const lines = parseMarkdown(page.markdown);
      const found = takeFacts(lines, page.facts, kind);
      return createDocument(withoutTaken(lines, found), found.facts);
    });
    if (!state || state.length > MAX_PAGE_BYTES) {
      result.tooLong.push(page.title);
      continue;
    }
    const pageId = await db.transaction(async (tx) => {
      const updatedAt = page.updatedAt ? new Date(page.updatedAt) : new Date();
      const [created] = await tx
        .insert(pages)
        .values({
          projectId: project.id,
          title: page.title,
          titleKey: pageKey(page.title),
          kind,
          hasOldFacts: false,
          lastSeq: 1,
          createdAt: page.createdAt ? new Date(page.createdAt) : updatedAt,
          updatedAt,
        })
        .onConflictDoNothing()
        .returning({ id: pages.id });
      if (!created) return null;
      await tx.insert(pageUpdates).values({ pageId: created.id, seq: 1, update: state, userId });
      return created.id;
    });
    if (pageId) {
      await indexPage(db, pageId, true);
      result.created++;
    } else {
      result.skipped.push(page.title);
    }
  }
  return result;
}

/** 1ページをMarkdownにする。1行目の見出しがタイトルになり、そのまま取り込み直せる。 */
export async function exportPage(
  db: Database,
  project: ProjectSummary,
  pageId: string,
): Promise<string> {
  const page = await getPage(db, project, pageId);
  await indexPage(db, pageId);
  return formatPageFile({ ...page, ...(await readLatest(db, pageId)) });
}

async function readLatest(db: Queryable, pageId: string) {
  const [row] = await db
    .select({ state: pageSnapshots.state, markdown: pageSnapshots.markdown })
    .from(pageSnapshots)
    .where(eq(pageSnapshots.pageId, pageId))
    .orderBy(desc(pageSnapshots.seq))
    .limit(1);
  return { facts: timed(() => readFacts(row?.state ?? null)), markdown: row?.markdown ?? '' };
}

/** 全ページを1つのzipにして、作りながら送る。ページが多くても、メモリに溜めない。 */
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
      .select({ id: pages.id, title: pages.title, kind: pages.kind, updatedAt: pages.updatedAt })
      .from(pages)
      .where(and(eq(pages.projectId, project.id), isNull(pages.deletedAt), gt(pages.id, after)))
      .orderBy(asc(pages.id))
      .limit(50);
    for (const page of batch) {
      await indexPage(db, page.id);
      const file = new ZipDeflate(fileName(page.title, used), { level: 6 });
      file.mtime = page.updatedAt;
      zip.add(file);
      file.push(strToU8(formatPageFile({ ...page, ...(await readLatest(db, page.id)) })), true);
      after = page.id;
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
