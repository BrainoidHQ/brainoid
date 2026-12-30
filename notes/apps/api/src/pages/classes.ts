import {
  type PageClass,
  type ProjectSummary,
  type PropertyDefinition,
  pageKey,
} from '@brainoid/contract';
import { definitionsOf } from '@brainoid/document';
import { asc, eq, sql } from 'drizzle-orm';
import type { Queryable } from '../db/client.ts';
import { pageProperties } from '../db/schema.ts';
import { contains, findPageByTitle } from './pages.ts';

/**
 * オントロジーのクラス。種類が「クラス」のページで、欄の「著者」と「[[人物]]」がプロパティの定義になる。
 *
 * 定義は、書くときの手助けと、一覧の列に使うだけ。違うことを書いても、書かなくても、断らない。
 */

export async function readDefinitions(
  db: Queryable,
  classPageId: string,
): Promise<PropertyDefinition[]> {
  const rows = await db
    .select({ name: pageProperties.name, values: pageProperties.values })
    .from(pageProperties)
    .where(eq(pageProperties.pageId, classPageId))
    .orderBy(asc(pageProperties.position));
  return definitionsOf({ type: null, properties: rows });
}

/** 型に選んだ名前が、クラスのページになっていれば、その定義。改名する前の名前でも見つかる。 */
export async function findClass(
  db: Queryable,
  project: ProjectSummary,
  title: string,
): Promise<PageClass | null> {
  const page = await findPageByTitle(db, project, title);
  if (page?.kind !== 'class') return null;
  return { title: page.title, properties: await readDefinitions(db, page.id) };
}

const NAMES = 12;

/** このプロジェクトで使われているプロパティの名前。同じことを、違う名前で書かないようにする。 */
export async function suggestProperties(
  db: Queryable,
  project: ProjectSummary,
  query: string,
): Promise<string[]> {
  const key = pageKey(query);
  const { rows } = await db.execute<{ name: string }>(sql`
    select max(o.name) as name from page_properties o
    join pages p on p.id = o.page_id and p.deleted_at is null
    where p.project_id = ${project.id} and o.name_key like ${contains(key)}
    group by o.name_key
    order by starts_with(o.name_key, ${key}) desc, count(*) desc, o.name_key
    limit ${NAMES}
  `);
  return rows.map((row) => row.name);
}
