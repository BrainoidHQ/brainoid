import { pageKey } from '@brainoid/contract';
import {
  formatMarkdown,
  type Line,
  lineText,
  readRelation,
  scanReferences,
} from '@brainoid/document';
import { type Bytes, readDocument, takeDocumentWarnings } from '@brainoid/document/server';
import { and, asc, desc, eq, exists, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { publish } from '../bus.ts';
import type { Database, Queryable } from '../db/client.ts';
import { links, pageSearch, pageSnapshots, pages, pageUpdates } from '../db/schema.ts';
import { log } from '../log.ts';
import { loadDocument } from './content.ts';
import { foldText, gramsOf } from './folding.ts';
import { keepPages } from './keeping.ts';

/** 本文から作る写し：一覧の書き出し、リンク、検索、履歴の版。いつでも作り直せる。 */

const EXCERPT_LENGTH = 120;
/** この間の編集は、履歴では1つの版にまとめる。 */
const VERSION_WINDOW_MS = 10 * 60 * 1000;

/**
 * 写しを、いまの本文に合わせる。途中で落ちても本文は無事で、
 * 次の回か、毎分の見回りが追いつく。
 */
export async function indexPage(db: Database, pageId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [page] = await tx.select().from(pages).where(eq(pages.id, pageId)).for('update');
    if (!page) return;
    const [search] = await tx
      .select({ seq: pageSearch.seq })
      .from(pageSearch)
      .where(eq(pageSearch.pageId, pageId));
    if (page.indexedSeq >= page.lastSeq && search && search.seq >= page.lastSeq) return;

    let lines: Line[] = [];
    let isByHuman = false;
    if (page.lastSeq > 0) {
      const { document, seq } = await loadDocument(tx, pageId);
      const state = document.encode();
      document.destroy();
      lines = readDocument(state);
      for (const warning of takeDocumentWarnings()) {
        log.warn({ pageId, warning }, '本文を読むときの警告');
      }
      isByHuman = await saveVersion(tx, pageId, seq, state, formatMarkdown(lines));
    }
    const added = await saveLinks(tx, page, findLinks(lines));
    if (isByHuman) await keepTouched(tx, page, added);
    await saveSearch(tx, page, page.lastSeq, bodyText(lines));
    await tx
      .update(pages)
      .set({ excerpt: excerptOf(lines), indexedSeq: page.lastSeq })
      .where(eq(pages.id, pageId));
  });
}

/** 履歴に残す。この回に、人が書いた分があればtrue。 */
async function saveVersion(
  tx: Queryable,
  pageId: string,
  seq: number,
  state: Bytes,
  markdown: string,
): Promise<boolean> {
  const [latest] = await tx
    .select()
    .from(pageSnapshots)
    .where(eq(pageSnapshots.pageId, pageId))
    .orderBy(desc(pageSnapshots.seq))
    .limit(1);
  // 写しの作り方が変わって作り直すときは、本文は変わっていない。
  if (latest?.seq === seq) return false;
  const authors = await tx
    .selectDistinct({ userId: pageUpdates.userId, byAi: sql<boolean>`run_id is not null` })
    .from(pageUpdates)
    .where(and(eq(pageUpdates.pageId, pageId), gt(pageUpdates.seq, latest?.seq ?? 0)));
  const userIds = authors.flatMap(({ userId }) => userId ?? []);
  const withAi = authors.some(({ byAi }) => byAi);
  const isSameVersion = latest && Date.now() - latest.startedAt.getTime() < VERSION_WINDOW_MS;
  if (isSameVersion) {
    const merged = [...new Set([...latest.userIds, ...userIds])];
    await tx
      .update(pageSnapshots)
      .set({
        seq,
        state,
        markdown,
        userIds: merged,
        withAi: withAi || latest.withAi,
        savedAt: new Date(),
      })
      .where(eq(pageSnapshots.id, latest.id));
  } else {
    await tx.insert(pageSnapshots).values({ pageId, seq, state, markdown, userIds, withAi });
  }
  return userIds.length > 0;
}

/**
 * 人が編集したページと、人がリンクを足した先のページを、「仮」から通常のページにする。
 * AIが書いたリンクや、もとからあったリンクでは、通常にならない。
 */
async function keepTouched(tx: Queryable, page: PageRow, added: FoundLink[]): Promise<void> {
  const keys = [...new Set(added.map((link) => link.targetKey))];
  const linked = keys.length
    ? and(eq(pages.projectId, page.projectId), inArray(pages.titleKey, keys))
    : undefined;
  await keepPages(tx, or(eq(pages.id, page.id), linked));
}

// ---- リンク ----

export interface FoundLink {
  targetKey: string;
  relationKey: string;
  targetTitle: string;
  relationName: string;
  position: number;
}

/** 本文の中の、同じプロジェクトのページへのリンク。 */
export function findLinks(lines: readonly Line[]): FoundLink[] {
  const found = new Map<string, FoundLink>();
  for (const line of lines) {
    if (line.kind === 'code') continue;
    const text = line.spans
      .map((span) => (span.formats.includes('code') ? ' '.repeat(span.text.length) : span.text))
      .join('');
    const relationName = readRelation(text) ?? '';
    const relationKey = pageKey(relationName);
    for (const { target } of scanReferences(text)) {
      if (target.kind !== 'page' || target.title.startsWith('/')) continue;
      const targetKey = pageKey(target.title);
      const id = JSON.stringify([targetKey, relationKey]);
      if (found.has(id)) continue;
      const { title: targetTitle } = target;
      found.set(id, { targetKey, relationKey, targetTitle, relationName, position: found.size });
    }
  }
  return [...found.values()];
}

type PageRow = typeof pages.$inferSelect;

/** リンクを入れ替え、この回に増えた分を返す。 */
async function saveLinks(tx: Queryable, page: PageRow, found: FoundLink[]): Promise<FoundLink[]> {
  const before = await tx.delete(links).where(eq(links.sourceId, page.id)).returning();
  if (found.length) {
    await tx
      .insert(links)
      .values(found.map((link) => ({ ...link, sourceId: page.id, projectId: page.projectId })));
  }
  const describe = (list: readonly { targetKey: string; relationKey: string }[]) =>
    JSON.stringify(list.map((link) => [link.targetKey, link.relationKey]).sort());
  if (describe(before) !== describe(found)) {
    await announceLinks(tx, page.projectId, [...before, ...found], page.titleKey);
  }
  const known = new Set(before.map((link) => link.targetKey));
  return found.filter((link) => !known.has(link.targetKey));
}

/** このページがつながっている先の、関連ページ欄を開いている人に知らせる。 */
export async function announcePage(tx: Queryable, page: { id: string; projectId: string }) {
  const found = await tx.select().from(links).where(eq(links.sourceId, page.id));
  await announceLinks(tx, page.projectId, found);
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

// ---- 検索 ----

export async function saveSearch(
  tx: Queryable,
  page: { id: string; projectId: string; title: string },
  seq: number,
  body: string,
): Promise<void> {
  const folded = `${foldText(page.title)}\n${foldText(body)}`;
  const values = { seq, body, folded, grams: gramsOf(page.projectId, folded) };
  await tx
    .insert(pageSearch)
    .values({ pageId: page.id, ...values })
    .onConflictDoUpdate({ target: pageSearch.pageId, set: values });
}

/** 画面で読めるとおりの文字。URLも探せるように、リンクの文字の後ろに残す。 */
const bodyText = (lines: readonly Line[]): string =>
  lines
    .map((line) =>
      lineText(line)
        .replace(/\[\[([^\]]+)\]\]/g, '$1')
        .replace(/!?\[([^\]]*)\]\(([^)]*)\)/g, '$1 $2')
        .trim(),
    )
    .filter(Boolean)
    .join('\n');

/** 一覧に出す書き出し。「著者:: …」の行はどのページも似ているので、ほかに何もないときだけ使う。 */
const excerptOf = (lines: readonly Line[]): string =>
  joinExcerpt(lines.filter((line) => readRelation(lineText(line)) === null)) || joinExcerpt(lines);

function joinExcerpt(lines: readonly Line[]): string {
  let excerpt = '';
  for (const line of lines) {
    // 記号、アイコン、長いURLは、一覧では読みにくいだけなので外す。
    const text = lineText(line)
      .replace(/!\[[^\]]*\]\([^)]*\)|\[\[[^\]]+\.icon\]\]/g, '')
      .replace(/\[\[([^\]]+)\]\]/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .trim();
    if (text) excerpt += (excerpt ? ' ' : '') + text;
    if (excerpt.length >= EXCERPT_LENGTH) break;
  }
  return [...excerpt].slice(0, EXCERPT_LENGTH).join('');
}

// ---- 遅れを取り戻す ----

/** 反映が遅れているページ。同期サーバーが止まったときの取りこぼしを拾う。 */
export async function findUnindexed(db: Queryable, olderThan: Date, limit = 50): Promise<string[]> {
  const rows = await db
    .select({ id: pages.id })
    .from(pages)
    .where(and(gt(pages.lastSeq, pages.indexedSeq), lt(pages.updatedAt, olderThan)))
    .orderBy(asc(pages.updatedAt))
    .limit(limit);
  return rows.map((row) => row.id);
}

/**
 * 検索の写しがないか、古いページ。写しの作り方が変わったときと、
 * 入れ替えの間に前の版のサーバーが反映したページで起きる。
 */
export async function findUnsearchable(db: Queryable, limit = 50): Promise<string[]> {
  const rows = await db
    .select({ id: pages.id })
    .from(pages)
    .leftJoin(pageSearch, eq(pageSearch.pageId, pages.id))
    .where(or(isNull(pageSearch.pageId), lt(pageSearch.seq, pages.indexedSeq)))
    .limit(limit);
  return rows.map((row) => row.id);
}

const OWN_PAGES_MAX = 10;

/**
 * この人が書いてまだ反映されていない分を、いま反映する。
 * 書いた直後に一覧を見ても、自分の書いたものが必ず入っているようにするため。
 */
export async function indexOwnEdits(db: Database, projectId: string, userId: string) {
  const own = db
    .select({ one: sql`1` })
    .from(pageUpdates)
    .where(
      and(
        eq(pageUpdates.pageId, pages.id),
        gt(pageUpdates.seq, pages.indexedSeq),
        eq(pageUpdates.userId, userId),
      ),
    );
  const rows = await db
    .select({ id: pages.id })
    .from(pages)
    .where(and(eq(pages.projectId, projectId), gt(pages.lastSeq, pages.indexedSeq), exists(own)))
    .orderBy(desc(pages.updatedAt))
    .limit(OWN_PAGES_MAX);
  for (const { id } of rows) await indexPage(db, id);
}
