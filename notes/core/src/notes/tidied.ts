import {
  isTypeRelation,
  type NoteFacts,
  noteKey,
  type ProjectSummary,
  type TidiedField,
  TYPE_NAME,
} from '@brainoid/notes-contract';
import type { FactsStore } from '@brainoid/notes-document';
import { editDocument } from '@brainoid/notes-document/server';
import type { Database, Queryable } from '@brainoid/shared-server';
import { and, eq, sql } from 'drizzle-orm';
import { TOPIC_NAME } from '../ai/tidying.ts';
import { publish } from '../bus.ts';
import { holdRun, withAccess } from '../projects/access.ts';
import { agentRuns, noteTidying, tidiedFields } from '../schema.ts';
import { recordArrival } from './arrivals.ts';
import { appendUpdate, lockNote } from './content.ts';
import { editHeld } from './edit.ts';
import { readNoteFacts } from './filling.ts';
import { indexNote } from './indexing.ts';
import { getNote } from './notes.ts';
import {
  protectTouched,
  readTidiedRows,
  stopTidying,
  type TidiedRow,
  TYPE_KEY,
  valuesIn,
} from './tidied-records.ts';

/** AIが見つけた型と値を、ノートの欄に入れる。元に戻すのも、ここ。本文には触らない。 */

const TOPIC_KEY = noteKey(TOPIC_NAME);

type Entry = TidiedField['values'][number];

export interface Proposal {
  type: Entry | null;
  properties: TidiedField[];
}

/** AIが入れたままの値を除いた欄と、もう触らない欄。除いた分は、読み直して入れ替える。 */
export function withoutTidied(
  facts: NoteFacts,
  rows: readonly TidiedRow[],
): { facts: NoteFacts; decided: string[] } {
  const open = rows.filter((row) => isOpen(facts, row));
  const openKeys = new Set(open.map(({ nameKey }) => nameKey));
  const addedKeys = new Set(open.filter(({ isAdded }) => isAdded).map(({ nameKey }) => nameKey));
  return {
    facts: {
      type: openKeys.has(TYPE_KEY) ? null : facts.type,
      properties: facts.properties
        .filter(({ name }) => !addedKeys.has(noteKey(name)))
        .map(({ name, values }) => ({ name, values: openKeys.has(noteKey(name)) ? [] : values })),
    },
    decided: rows.filter(({ isDecided }) => isDecided).map(({ name }) => name),
  };
}

/** AIが直してよい欄か。人が決めた欄と、人が値を足した欄は、もう直さない。 */
const isOpen = (facts: NoteFacts, row: TidiedRow): boolean =>
  !row.isDecided &&
  row.values.length > 0 &&
  valuesIn(facts, row.nameKey).every((value) => row.values.some((one) => one.value === value));

export interface Reading {
  /** AIに読ませたときの型。AIが入れたままの型ならnull。 */
  type: string | null;
  /** この型で決めている欄か。 */
  isDefined(type: string, nameKey: string): boolean;
  /** よりどころの文が、いまの本文にもあるか。 */
  isStillWritten(quote: string): boolean;
}

/**
 * 空の欄に値を入れ、前に入れた値を入れ替える。人が書いた値がある欄と、人が決めた欄には触らない。
 * それは、ノートを押さえてから確かめるので、AIが読んでいる間に人が書いた値も守られる。入れたかを返す。
 */
export async function applyTidied(
  db: Database,
  runId: string,
  noteId: string,
  reading: Reading,
  proposal: Proposal,
): Promise<boolean> {
  const isApplied = await db.transaction(async (tx) => {
    await holdRun(tx, runId);
    const note = await lockNote(tx, noteId);
    // 一般公開していれば、知らないうちに、公開の中身が変わってしまう。
    if (note.kind !== 'note' || note.publishedAt) return false;
    const [planned] = await tx.select().from(noteTidying).where(eq(noteTidying.noteId, noteId));
    if (planned?.isStopped) return false;
    const { facts, state } = await readNoteFacts(tx, noteId);
    await protectTouched(tx, noteId, facts);
    const rows = await readTidiedRows(tx, noteId);
    // 読んでいる間に、人が型を決めた。その型で、次の回に読み直す。
    if (withoutTidied(facts, rows).facts.type !== reading.type) return false;

    const changes = planChanges(facts, rows, reading, proposal);
    const update = editDocument(state, undefined, (store) => putChanges(store, changes));
    if (update) await appendUpdate(tx, noteId, update, null, runId);
    for (const change of changes) await saveChange(tx, noteId, change);

    const type = changes.find(({ nameKey }) => nameKey === TYPE_KEY)?.after[0];
    if (type && type.value !== facts.type) await recordArrival(tx, note, noteKey(type.value));
    const fills = changes
      .filter(({ nameKey, after }) => nameKey !== TYPE_KEY && after.length)
      .map(({ name, after }) => ({ name, values: after.map(({ value }) => value) }));
    await tx.update(agentRuns).set({ fills }).where(eq(agentRuns.id, runId));
    await publish(tx, { type: 'note', noteId });
    return true;
  });
  if (isApplied) await indexNote(db, noteId);
  return isApplied;
}

interface Change {
  nameKey: string;
  name: string;
  /** いまの、AIが入れたままの値。 */
  before: Entry[];
  after: Entry[];
  isAdded: boolean;
}

function planChanges(
  facts: NoteFacts,
  rows: readonly TidiedRow[],
  { isDefined, isStillWritten }: Reading,
  proposal: Proposal,
): Change[] {
  const rowOf = (nameKey: string) => rows.find((row) => row.nameKey === nameKey);
  const isFree = (nameKey: string) => {
    const row = rowOf(nameKey);
    if (row && (row.isDecided || row.values.length)) return isOpen(facts, row);
    return !valuesIn(facts, nameKey).length;
  };
  /** 新しく見つからなくても、よりどころの文が残っている値は、そのままにする。 */
  const keep = (nameKey: string) =>
    (rowOf(nameKey)?.values ?? []).filter(({ quote }) => isStillWritten(quote));

  const typeAfter = proposal.type ? [proposal.type] : keep(TYPE_KEY);
  const type = isFree(TYPE_KEY) ? (typeAfter[0]?.value ?? null) : facts.type;
  const proposed = new Map(proposal.properties.map((one) => [noteKey(one.name), one]));
  const found = new Map(rows.map(({ nameKey, name }) => [nameKey, name]));
  for (const [nameKey, { name }] of proposed) found.set(nameKey, name);
  found.set(TYPE_KEY, TYPE_NAME);

  const known = new Set(facts.properties.map(({ name }) => noteKey(name)));
  const changes: Change[] = [];
  for (const [nameKey, name] of found) {
    if (!isFree(nameKey)) continue;
    const row = rowOf(nameKey);
    const before = row?.values ?? [];
    const isAdded = row?.values.length ? row.isAdded : !known.has(nameKey);
    const values = proposed.get(nameKey)?.values ?? [];
    // 型が変わって、どこにも決まりのなくなった欄は、残さない。
    const isNeeded = !isAdded || nameKey === TOPIC_KEY || (type && isDefined(type, nameKey));
    const after =
      nameKey === TYPE_KEY ? typeAfter : values.length ? values : isNeeded ? keep(nameKey) : [];
    if (before.length || after.length) changes.push({ nameKey, name, before, after, isAdded });
  }
  return changes;
}

function putChanges(store: FactsStore, changes: readonly Change[]): void {
  for (const { nameKey, name, before, after, isAdded } of changes) {
    const values = after.map(({ value }) => value);
    if (nameKey === TYPE_KEY) {
      store.setType(values[0] ?? null);
      continue;
    }
    for (const { value } of before) if (!values.includes(value)) store.removeValue(name, value);
    if (values.length) store.add(name, values);
    else if (isAdded) removeEmpty(store, nameKey);
  }
}

/** AIが作った欄に何も残らなければ、欄ごと消す。人が足した値があれば残す。 */
function removeEmpty(store: FactsStore, nameKey: string): void {
  const property = store.read().properties.find(({ name }) => noteKey(name) === nameKey);
  if (property && !property.values.length) store.removeProperty(property.name);
}

async function saveChange(
  tx: Queryable,
  noteId: string,
  { nameKey, name, after, isAdded }: Change,
): Promise<void> {
  const field = and(eq(tidiedFields.noteId, noteId), eq(tidiedFields.nameKey, nameKey));
  if (!after.length) {
    await tx.delete(tidiedFields).where(field);
    return;
  }
  const saved = { name, values: after, isAdded };
  await tx
    .insert(tidiedFields)
    .values({ noteId, nameKey, ...saved })
    .onConflictDoUpdate({ target: [tidiedFields.noteId, tidiedFields.nameKey], set: saved });
}

// ---- 人が見て、決める ----

/** AIが入れて、人がまだ触れていない値。 */
export async function listTidied(
  db: Queryable,
  project: ProjectSummary,
  noteId: string,
): Promise<TidiedField[]> {
  await getNote(db, project, noteId);
  const rows = await db
    .select({ name: tidiedFields.name, values: tidiedFields.values })
    .from(tidiedFields)
    .where(and(eq(tidiedFields.noteId, noteId), sql`${tidiedFields.values} <> '[]'::jsonb`))
    .orderBy(tidiedFields.nameKey);
  return rows;
}

/** 合っていると決める。人が書いた値と同じ扱いになり、元に戻しても消えない。 */
export async function confirmTidied(
  db: Database,
  project: ProjectSummary,
  userId: string,
  noteId: string,
  name: string,
): Promise<void> {
  await getNote(db, project, noteId);
  await withAccess(db, project, userId, async (tx) => {
    await lockNote(tx, noteId);
    const nameKey = isTypeRelation(name) ? TYPE_KEY : noteKey(name);
    await tx
      .update(tidiedFields)
      .set({ values: [], isDecided: true })
      .where(and(eq(tidiedFields.noteId, noteId), eq(tidiedFields.nameKey, nameKey)));
    await publish(tx, { type: 'note', noteId });
  });
}

/**
 * AIがこのノートに入れたものを、すべて消す。人が直した値、確かめた値、足した値は残る。
 * 同じものをまた入れないように、このノートは、そのあとは自動では整えない。
 */
export async function undoTidied(
  db: Database,
  project: ProjectSummary,
  userId: string,
  noteId: string,
): Promise<void> {
  await getNote(db, project, noteId);
  // 直したばかりで、まだ反映されていない分を、先に人が決めた欄にする。
  await indexNote(db, noteId);
  await withAccess(db, project, userId, async (tx) => {
    await lockNote(tx, noteId);
    const rows = await readTidiedRows(tx, noteId);
    await editHeld(
      tx,
      noteId,
      null,
      () => {},
      (store) => {
        for (const { nameKey, name, values, isAdded } of rows) {
          for (const { value } of values) {
            if (nameKey !== TYPE_KEY) store.removeValue(name, value);
            else if (store.read().type === value) store.setType(null);
          }
          if (isAdded && values.length) removeEmpty(store, nameKey);
        }
      },
    );
    await tx
      .update(tidiedFields)
      .set({ values: [], isDecided: true })
      .where(eq(tidiedFields.noteId, noteId));
    await stopTidying(tx, noteId);
    await publish(tx, { type: 'note', noteId });
  });
  await indexNote(db, noteId);
}
