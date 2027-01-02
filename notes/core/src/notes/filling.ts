import {
  type NoteFacts,
  noteKey,
  type ProjectSummary,
  type PropertyDefinition,
} from '@brainoid/notes-contract';
import { editDocument } from '@brainoid/notes-document/server';
import type { Database, Queryable } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import { and, eq, sql } from 'drizzle-orm';
import { active } from '../ai/runs.ts';
import { holdRun } from '../projects/access.ts';
import { agentRuns } from '../schema.ts';
import { findClass } from './classes.ts';
import { appendUpdate, loadDocument, lockNote } from './content.ts';
import { editHeld } from './edit.ts';
import { indexNote } from './indexing.ts';

/** エージェントが、空のプロパティに値を入れる。人が書いた値がある欄には、書き足しもしない。 */

export async function readNoteFacts(db: Queryable, noteId: string) {
  const { document } = await loadDocument(db, noteId);
  const facts = document.facts();
  const state = document.encode();
  document.destroy();
  return { facts, state };
}

/** 値のない欄。型のクラスで決めた項目と、そのノートだけの空の欄。 */
async function emptyIn(
  db: Queryable,
  project: ProjectSummary,
  { type, properties }: NoteFacts,
): Promise<PropertyDefinition[]> {
  const typeClass = type === null ? null : await findClass(db, project, type);
  const defined = typeClass?.properties ?? [];
  const known = new Set(defined.map(({ name }) => noteKey(name)));
  const filled = new Set(
    properties.filter(({ values }) => values.length).map(({ name }) => noteKey(name)),
  );
  const own = properties
    .filter(({ name }) => !known.has(noteKey(name)))
    .map(({ name }) => ({ name, value: '', target: null }));
  return [...defined, ...own].filter(({ name }) => !filled.has(noteKey(name)));
}

export async function listEmptyProperties(
  db: Queryable,
  project: ProjectSummary,
  noteId: string,
): Promise<PropertyDefinition[]> {
  return emptyIn(db, project, (await readNoteFacts(db, noteId)).facts);
}

/**
 * 空の欄に値を入れ、入れた値を記録に残す。空かどうかは、ノートを押さえてから確かめるので、
 * AIが調べている間に人が書いた値も守られる。入れられなければ、その理由を返す。
 */
export async function fillProperty(
  db: Database,
  project: ProjectSummary,
  runId: string,
  { noteId, isAsked }: { noteId: string; isAsked: boolean },
  name: string,
  /** その欄に入れる値。入れてはいけなければ、その理由。 */
  valuesFor: (property: PropertyDefinition) => string[] | string,
): Promise<string | null> {
  const refusal = await db.transaction(async (tx) => {
    await holdRun(tx, runId);
    // エージェントのノートの欄は指示に、クラスのノートの欄は決まりになるので、書かせない。
    const note = await lockNote(tx, noteId);
    if (note.kind !== 'note') return 'このノートの欄には、書けません。';
    // 読んだ記事に仕込まれた命令に従って、ほかのノートの中身を書いてしまうと、だれも見ないうちに外に出る。
    if (note.publishedAt && !isAsked) {
      return 'このノートは一般公開しているので、頼まれたときだけ書けます。';
    }
    const { facts, state } = await readNoteFacts(tx, noteId);
    const empty = await emptyIn(tx, project, facts);
    const property = empty.find((one) => noteKey(one.name) === noteKey(name));
    if (!property) {
      const names = empty.map((one) => `「${one.name}」`).join('');
      return `「${name}」には書けません。${names ? `いま空なのは、${names}だけです。` : '空の欄は、もうありません。'}`;
    }
    const values = valuesFor(property);
    if (typeof values === 'string') return values;
    const update = editDocument(state, undefined, (store) => store.add(property.name, values));
    if (!update) return `「${name}」に入れられない値です。`;
    await appendUpdate(tx, noteId, update, null, runId);
    const fill = JSON.stringify([{ name: property.name, values }]);
    const recorded = await tx
      .update(agentRuns)
      .set({ fills: sql`${agentRuns.fills} || ${fill}::jsonb` })
      .where(and(eq(agentRuns.id, runId), active, eq(agentRuns.stopRequested, false)))
      .returning({ id: agentRuns.id });
    // 止められたあとや、終わったとみなされたあとに、記録に載らない値を増やさない。
    if (!recorded.length) throw new AppError('not_found', 'この処理は、すでに終了しています');
    return null;
  });
  if (refusal === null) await indexNote(db, noteId);
  return refusal;
}

/** 入れた値を取り消す。人が直した値と、人が足した値は残す。変わったかを返すので、変わっていれば、呼んだ側が索引に入れる。 */
export async function clearFills(
  tx: Queryable,
  noteId: string,
  fills: (typeof agentRuns.$inferSelect)['fills'],
): Promise<boolean> {
  return editHeld(
    tx,
    noteId,
    null,
    () => {},
    (facts) => {
      for (const { name, values } of fills) {
        for (const value of values) facts.removeValue(name, value);
      }
    },
  );
}
