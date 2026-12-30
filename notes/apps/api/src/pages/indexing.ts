import {
  isTypeRelation,
  NO_FACTS,
  type PageFacts,
  type PageKind,
  pageKey,
} from '@brainoid/contract';
import {
  formatMarkdown,
  type Line,
  lineText,
  linkedTitles,
  maskedLine,
  readImage,
  scanReferences,
  withFacts,
} from '@brainoid/document';
import { type Bytes, readDocument, takeDocumentWarnings } from '@brainoid/document/server';
import { and, asc, desc, eq, exists, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { publish } from '../bus.ts';
import type { Database, Queryable } from '../db/client.ts';
import {
  links,
  pageProperties,
  pageSearch,
  pageSnapshots,
  pages,
  pageUpdates,
} from '../db/schema.ts';
import { timed } from '../limits/work.ts';
import { recordWriting } from '../limits/writing.ts';
import { log } from '../log.ts';
import { noteArrival, noteChanges, type PropertyChange } from './arrivals.ts';
import { loadDocument } from './content.ts';
import { foldText, gramsOf } from './folding.ts';
import { keepPages } from './keeping.ts';
import { moveOldFacts } from './old-facts.ts';

/** 欄と本文から作る写し：一覧の書き出し、リンク、プロパティ、検索、履歴の版。いつでも作り直せる。 */

const EXCERPT_LENGTH = 120;
/** この間の編集は、履歴では1つの版にまとめる。 */
const VERSION_WINDOW_MS = 10 * 60 * 1000;

/**
 * 写しを、いまの本文に合わせる。途中で落ちても本文は無事で、
 * 次の回か、毎分の見回りが追いつく。
 */
export async function indexPage(
  db: Database,
  pageId: string,
  /** まとめて取り込んだページでは、エージェントを働かせない。一度に、費用の上限まで使ってしまう。 */
  isImported = false,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(pages).where(eq(pages.id, pageId)).for('update');
    if (!before) return;
    const page = before.hasOldFacts ? await takeOldFacts(tx, before) : before;
    const [search] = await tx
      .select({ seq: pageSearch.seq })
      .from(pageSearch)
      .where(eq(pageSearch.pageId, pageId));
    if (page.indexedSeq >= page.lastSeq && search && search.seq >= page.lastSeq) return;

    let facts: PageFacts = NO_FACTS;
    let lines: Line[] = [];
    let isByHuman = false;
    let isRewritten = false;
    if (page.lastSeq > 0) {
      const { document, seq } = await loadDocument(tx, pageId);
      const read = timed(() => {
        const state = document.encode();
        const lines = readDocument(state);
        return { state, facts: document.facts(), lines, markdown: formatMarkdown(lines) };
      });
      document.destroy();
      ({ facts, lines } = read);
      for (const warning of takeDocumentWarnings()) {
        log.warn({ pageId, warning }, '本文を読むときの警告');
      }
      const version = await saveVersion(tx, pageId, seq, read.state, read.markdown);
      ({ isByHuman, isRewritten } = version);
    }
    const { added, newType } = await saveLinks(
      tx,
      page,
      timed(() => findLinks(facts, lines, page.kind)),
    );
    const changes = await saveProperties(tx, page, facts);
    if (isByHuman) await keepTouched(tx, page, added);
    // AIが付けた型や、AIが入れた値では働かせない。エージェントが、互いを動かし続けないように。
    if (isByHuman && !isImported) {
      if (newType !== null) await noteArrival(tx, page, newType);
      const isEdited = isRewritten || newType !== null || changes.length > 0;
      if (isEdited && facts.type !== null) {
        await noteChanges(tx, page, pageKey(facts.type), changes);
      }
    }
    await saveSearch(tx, page, page.lastSeq, bodyText(withFacts(withoutImages(facts), lines)));
    await tx
      .update(pages)
      .set({
        excerpt: excerptOf(lines) || excerptOf(withFacts(withoutImages(facts), [])),
        image: firstImage(lines),
        indexedSeq: page.lastSeq,
      })
      .where(eq(pages.id, pageId));
  });
}

/** 欄に移す前の本文を、履歴の1つの版として残してから移す。 */
async function takeOldFacts(tx: Queryable, page: PageRow): Promise<PageRow> {
  if (page.lastSeq > 0) {
    const { document, seq } = await loadDocument(tx, page.id);
    const state = document.encode();
    document.destroy();
    await saveVersion(tx, page.id, seq, state, formatMarkdown(readDocument(state)));
    await closeVersion(tx, page.id);
  }
  await moveOldFacts(tx, page);
  const [moved] = await tx.select().from(pages).where(eq(pages.id, page.id));
  return { ...(moved ?? page), indexedSeq: -1 };
}

/** 今の版をここで区切る。続けて書いても、10分以内だからと同じ版にまとめられない。 */
export async function closeVersion(db: Queryable, pageId: string): Promise<void> {
  const [latest] = await db
    .select({ id: pageSnapshots.id })
    .from(pageSnapshots)
    .where(eq(pageSnapshots.pageId, pageId))
    .orderBy(desc(pageSnapshots.seq))
    .limit(1);
  if (!latest) return;
  await db
    .update(pageSnapshots)
    .set({ startedAt: new Date(0) })
    .where(eq(pageSnapshots.id, latest.id));
}

/** 履歴に残す。この回に、人が書いた分があるかと、本文の文字が変わったかを返す。 */
async function saveVersion(
  tx: Queryable,
  pageId: string,
  seq: number,
  state: Bytes,
  markdown: string,
): Promise<{ isByHuman: boolean; isRewritten: boolean }> {
  const [latest] = await tx
    .select()
    .from(pageSnapshots)
    .where(eq(pageSnapshots.pageId, pageId))
    .orderBy(desc(pageSnapshots.seq))
    .limit(1);
  // 写しの作り方が変わって作り直すときは、本文は変わっていない。
  if (latest?.seq === seq) return { isByHuman: false, isRewritten: false };
  const byAi = sql<boolean>`${pageUpdates.runId} is not null`;
  const authors = await tx
    .select({
      userId: pageUpdates.userId,
      byAi,
      bytes: sql`sum(octet_length(${pageUpdates.update}))`.mapWith(Number),
    })
    .from(pageUpdates)
    .where(and(eq(pageUpdates.pageId, pageId), gt(pageUpdates.seq, latest?.seq ?? 0)))
    .groupBy(pageUpdates.userId, byAi);
  const userIds = [...new Set(authors.flatMap(({ userId }) => userId ?? []))];
  const withAi = authors.some(({ byAi }) => byAi);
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
  const textOf = (written = '') => written.replace(/\s+/g, '');
  return {
    isByHuman: userIds.length > 0,
    isRewritten: textOf(latest?.markdown) !== textOf(markdown),
  };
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

/** 型のつながりに付ける名前。 */
export const TYPE_NAME = '型';

export interface FoundLink {
  targetKey: string;
  relationKey: string;
  targetTitle: string;
  relationName: string;
  position: number;
  isDefinition: boolean;
}

/** 欄と本文にある、同じプロジェクトのページへのリンク。 */
export function findLinks(
  { type, properties }: PageFacts,
  lines: readonly Line[],
  kind: PageKind = 'page',
): FoundLink[] {
  const found = new Map<string, FoundLink>();
  const add = (titles: readonly string[], relationName: string, isDefinition = false) => {
    const relationKey = pageKey(relationName);
    for (const targetTitle of titles) {
      const targetKey = pageKey(targetTitle);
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

type PageRow = typeof pages.$inferSelect;

/** リンクを入れ替え、この回に増えた分と、この回に付いた型を返す。 */
async function saveLinks(
  tx: Queryable,
  page: PageRow,
  found: FoundLink[],
): Promise<{ added: FoundLink[]; newType: string | null }> {
  const before = await tx.delete(links).where(eq(links.sourceId, page.id)).returning();
  if (found.length) {
    await tx
      .insert(links)
      .values(found.map((link) => ({ ...link, sourceId: page.id, projectId: page.projectId })));
  }
  const describe = (list: readonly Omit<FoundLink, 'position'>[]) =>
    JSON.stringify(
      list.map((link) => [link.targetKey, link.relationKey, link.isDefinition]).sort(),
    );
  if (describe(before) !== describe(found)) {
    await announceLinks(tx, page.projectId, [...before, ...found], page.titleKey);
  }
  const known = new Set(before.map((link) => link.targetKey));
  const typeOf = (list: readonly { relationKey: string; targetKey: string }[]) =>
    list.find((link) => isTypeRelation(link.relationKey))?.targetKey ?? null;
  const type = typeOf(found);
  return {
    added: found.filter((link) => !known.has(link.targetKey)),
    newType: type === typeOf(before) ? null : type,
  };
}

/** 欄の写しを入れ替え、値が変わった欄を返す。 */
async function saveProperties(
  tx: Queryable,
  page: PageRow,
  { type, properties }: PageFacts,
): Promise<PropertyChange[]> {
  const rows = properties.map(({ name, values }, position) => ({
    pageId: page.id,
    nameKey: pageKey(name),
    name,
    values,
    position,
  }));
  const before = await tx
    .delete(pageProperties)
    .where(eq(pageProperties.pageId, page.id))
    .returning();
  if (rows.length) await tx.insert(pageProperties).values(rows);
  const describe = (list: readonly { position: number; name: string; values: string[] }[]) =>
    JSON.stringify(
      list.toSorted((a, b) => a.position - b.position).map(({ name, values }) => [name, values]),
    );
  if (describe(before) === describe(rows)) return [];
  // 型のページの一覧では、値が列に並ぶ。クラスのページでは、その列が決まる。
  if (type !== null) await announceLinks(tx, page.projectId, [], pageKey(type));
  if (page.kind === 'class') await announceLinks(tx, page.projectId, [], page.titleKey);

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

/** 一覧に出す書き出し。 */
function excerptOf(lines: readonly Line[]): string {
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

/** 画像だけの欄は、一覧に出しても読めないので、書き出しにも検索にも入れない。 */
const withoutImages = ({ type, properties }: PageFacts): PageFacts => ({
  type,
  properties: properties.filter(({ values }) => !values.length || !values.every(readImage)),
});

function firstImage(lines: readonly Line[]): string | null {
  for (const line of lines) {
    for (const { target } of scanReferences(maskedLine(line))) {
      if (target.kind === 'image' && target.url.startsWith('https://')) return target.url;
    }
  }
  return null;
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
 * 検索の写しがないか、古いページと、まだ欄に移していないページ。写しの作り方が変わったときと、
 * 入れ替えの間に前の版のサーバーが反映したページで起きる。
 */
export async function findUnsearchable(db: Queryable, limit = 50): Promise<string[]> {
  const rows = await db
    .select({ id: pages.id })
    .from(pages)
    .leftJoin(pageSearch, eq(pageSearch.pageId, pages.id))
    .where(or(isNull(pageSearch.pageId), lt(pageSearch.seq, pages.indexedSeq), pages.hasOldFacts))
    .limit(limit);
  return rows.map((row) => row.id);
}

const OWN_PAGES_MAX = 10;
/** 大きなページが続いても、一覧を待たせすぎない。残りは、同期サーバーが反映する。 */
const OWN_PAGES_LIMIT_MS = 5_000;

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
  const deadline = Date.now() + OWN_PAGES_LIMIT_MS;
  for (const { id } of rows) {
    if (Date.now() > deadline) return;
    await indexPage(db, id);
  }
}
