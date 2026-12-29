import {
  AI_NAME,
  type PageVersion,
  type PageVersionContent,
  type ProjectSummary,
  WITHDRAWN_NAME,
} from '@brainoid/contract';
import { parseMarkdown, takeFacts, withoutTaken } from '@brainoid/document';
import { $setLines, readFacts } from '@brainoid/document/server';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Database, Queryable } from '../db/client.ts';
import { pageSnapshots, users } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { editPage } from './edit.ts';
import { closeVersion, indexPage } from './indexing.ts';
import { getPage } from './pages.ts';

const VERSIONS = 200;

const columns = {
  id: pageSnapshots.id,
  savedAt: pageSnapshots.savedAt,
  userIds: pageSnapshots.userIds,
  withAi: pageSnapshots.withAi,
};
type Row = { id: string; savedAt: Date; userIds: string[]; withAi: boolean };

export async function listVersions(
  db: Database,
  project: ProjectSummary,
  pageId: string,
): Promise<PageVersion[]> {
  await getPage(db, project, pageId);
  // いま書いたばかりの分も、先頭の版として見えるようにする。
  await indexPage(db, pageId);
  const rows = await db
    .select(columns)
    .from(pageSnapshots)
    .where(eq(pageSnapshots.pageId, pageId))
    .orderBy(desc(pageSnapshots.seq))
    .limit(VERSIONS);
  return withNames(db, rows);
}

export async function getVersion(
  db: Database,
  project: ProjectSummary,
  pageId: string,
  versionId: string,
): Promise<PageVersionContent> {
  await getPage(db, project, pageId);
  const [row] = await db
    .select({ ...columns, state: pageSnapshots.state, markdown: pageSnapshots.markdown })
    .from(pageSnapshots)
    .where(and(eq(pageSnapshots.pageId, pageId), eq(pageSnapshots.id, versionId)));
  if (!row) throw new AppError('not_found', 'この版は、もう残っていません');
  const [version] = await withNames(db, [row]);
  return { ...(version as PageVersion), facts: readFacts(row.state), markdown: row.markdown };
}

/**
 * 前の版の内容で、新しく書き直す。戻す前の内容も、履歴に残る。
 * 型やプロパティを本文に書いていたころの版なら、いまの欄に入れる。
 */
export async function restoreVersion(
  db: Database,
  project: ProjectSummary,
  userId: string,
  pageId: string,
  versionId: string,
): Promise<void> {
  const { kind } = await getPage(db, project, pageId);
  const { facts, markdown } = await getVersion(db, project, pageId, versionId);
  const lines = parseMarkdown(markdown);
  const found = takeFacts(lines, facts, kind);
  await indexPage(db, pageId);
  await closeVersion(db, pageId);
  await editPage(
    db,
    pageId,
    userId,
    () => $setLines(withoutTaken(lines, found)),
    (store) => store.replace(found.facts),
  );
}

async function withNames(db: Queryable, rows: Row[]): Promise<PageVersion[]> {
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
