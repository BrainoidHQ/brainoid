import {
  type PageFacts,
  type ProjectSummary,
  type PropertyDefinition,
  pageKey,
} from '@brainoid/contract';
import { editDocument } from '@brainoid/document/server';
import { and, eq, sql } from 'drizzle-orm';
import { active } from '../ai/runs.ts';
import type { Database, Queryable } from '../db/client.ts';
import { agentRuns } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { findClass } from './classes.ts';
import { appendUpdate, loadDocument, lockPage } from './content.ts';
import { editPage } from './edit.ts';
import { indexPage } from './indexing.ts';

/** エージェントが、空のプロパティに値を入れる。人が書いた値がある欄には、書き足しもしない。 */

async function readPageFacts(db: Queryable, pageId: string) {
  const { document } = await loadDocument(db, pageId);
  const facts = document.facts();
  const state = document.encode();
  document.destroy();
  return { facts, state };
}

/** 値のない欄。型のクラスで決めた項目と、そのページだけの空の欄。 */
async function emptyIn(
  db: Queryable,
  project: ProjectSummary,
  { type, properties }: PageFacts,
): Promise<PropertyDefinition[]> {
  const typeClass = type === null ? null : await findClass(db, project, type);
  const defined = typeClass?.properties ?? [];
  const known = new Set(defined.map(({ name }) => pageKey(name)));
  const filled = new Set(
    properties.filter(({ values }) => values.length).map(({ name }) => pageKey(name)),
  );
  const own = properties
    .filter(({ name }) => !known.has(pageKey(name)))
    .map(({ name }) => ({ name, value: '', target: null }));
  return [...defined, ...own].filter(({ name }) => !filled.has(pageKey(name)));
}

export async function listEmptyProperties(
  db: Queryable,
  project: ProjectSummary,
  pageId: string,
): Promise<PropertyDefinition[]> {
  return emptyIn(db, project, (await readPageFacts(db, pageId)).facts);
}

/**
 * 空の欄に値を入れ、入れた値を記録に残す。空かどうかは、ページを押さえてから確かめるので、
 * AIが調べている間に人が書いた値も守られる。入れられなければ、その理由を返す。
 */
export async function fillProperty(
  db: Database,
  project: ProjectSummary,
  runId: string,
  { pageId, isAsked }: { pageId: string; isAsked: boolean },
  name: string,
  /** その欄に入れる値。入れてはいけなければ、その理由。 */
  valuesFor: (property: PropertyDefinition) => string[] | string,
): Promise<string | null> {
  const refusal = await db.transaction(async (tx) => {
    // エージェントのページの欄は指示に、クラスのページの欄は決まりになるので、書かせない。
    const page = await lockPage(tx, pageId);
    if (page.kind !== 'page') return 'このページの欄には、書けません。';
    // 読んだ記事に仕込まれた命令に従って、ほかのページの中身を書いてしまうと、だれも見ないうちに外に出る。
    if (page.publishedAt && !isAsked) {
      return 'このページは一般公開しているので、頼まれたときだけ書けます。';
    }
    const { facts, state } = await readPageFacts(tx, pageId);
    const empty = await emptyIn(tx, project, facts);
    const property = empty.find((one) => pageKey(one.name) === pageKey(name));
    if (!property) {
      const names = empty.map((one) => `「${one.name}」`).join('');
      return `「${name}」には書けません。${names ? `いま空なのは、${names}だけです。` : '空の欄は、もうありません。'}`;
    }
    const values = valuesFor(property);
    if (typeof values === 'string') return values;
    const update = editDocument(state, undefined, (store) => store.add(property.name, values));
    if (!update) return `「${name}」に入れられない値です。`;
    await appendUpdate(tx, pageId, update, null, runId);
    const fill = JSON.stringify([{ name: property.name, values }]);
    const recorded = await tx
      .update(agentRuns)
      .set({ fills: sql`${agentRuns.fills} || ${fill}::jsonb` })
      .where(and(eq(agentRuns.id, runId), active, eq(agentRuns.stopRequested, false)))
      .returning({ id: agentRuns.id });
    // 止められたあとや、終わったとみなされたあとに、記録に載らない値を増やさない。
    if (!recorded.length) throw new AppError('not_found', 'この仕事は、もう終わっています');
    return null;
  });
  if (refusal === null) await indexPage(db, pageId);
  return refusal;
}

/** 入れた値を取り消す。人が直した値と、人が足した値は残す。 */
export async function clearFills(
  db: Database,
  pageId: string,
  fills: (typeof agentRuns.$inferSelect)['fills'],
): Promise<void> {
  await editPage(
    db,
    pageId,
    null,
    () => {},
    (facts) => {
      for (const { name, values } of fills) {
        for (const value of values) facts.removeValue(name, value);
      }
    },
  );
}
