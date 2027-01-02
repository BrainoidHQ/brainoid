import {
  isAwaited,
  type NoteChange,
  type NoteTrigger,
  noteKey,
  patienceFor,
} from '@brainoid/notes-contract';
import type { Queryable } from '@brainoid/shared-server';
import { and, asc, eq, exists, isNull, lte, not, or, sql } from 'drizzle-orm';
import { TYPES } from '../notes/notes.ts';
import { agentArrivals, links, noteProperties, notes } from '../schema.ts';

/** ノートに起きたことを待つエージェントの、番を待っているノート。並べるのは、索引を作るとき（notes/arrivals.ts）。 */

const waitingFor = (agentNoteId: string) =>
  and(eq(agentArrivals.agentId, agentNoteId), isNull(agentArrivals.startedAt));

/** 待っている欄の、変わる前と、いまの値。 */
const selectValues = (db: Queryable, trigger: NoteTrigger | null) =>
  db
    .select({ before: agentArrivals.before, after: noteProperties.values })
    .from(agentArrivals)
    .innerJoin(notes, and(eq(notes.id, agentArrivals.noteId), isNull(notes.deletedAt)))
    .leftJoin(
      noteProperties,
      and(
        eq(noteProperties.noteId, agentArrivals.noteId),
        eq(
          noteProperties.nameKey,
          trigger && 'property' in trigger ? noteKey(trigger.property) : '',
        ),
      ),
    );

type Values = { before: string[] | null; after: string[] | null };

const isDue = (trigger: NoteTrigger | null, { before, after }: Values) =>
  !trigger || !('property' in trigger) || isAwaited(trigger, before ?? [], after ?? []);

export async function countWaiting(
  db: Queryable,
  agentNoteId: string,
  trigger: NoteTrigger | null,
): Promise<number> {
  const rows = await selectValues(db, trigger).where(waitingFor(agentNoteId));
  return rows.filter((row) => isDue(trigger, row)).length;
}

const ago = (minutes: number) => sql`now() - make_interval(mins => ${minutes})`;

/** 手が止まったノートを、古いものから1つ選ぶ。待っていたことが起きていなければ、列から外す。 */
export async function nextArrival(
  tx: Queryable,
  agentNoteId: string,
  trigger: NoteTrigger,
): Promise<{ noteId: string; change: NoteChange | null } | null> {
  const typed = tx
    .select({ one: sql`1` })
    .from(links)
    .where(
      and(
        eq(links.sourceId, agentArrivals.noteId),
        eq(links.targetKey, noteKey(trigger.type)),
        sql`${links.relationKey} in ${TYPES}`,
      ),
    );
  // 待っている間に型を外したノートは、列からも外す。付け直せば、また並ぶ。
  await tx.delete(agentArrivals).where(and(waitingFor(agentNoteId), not(exists(typed))));

  const { settled, longest } = patienceFor(trigger);
  const isSettled = or(
    lte(notes.updatedAt, ago(settled)),
    lte(agentArrivals.createdAt, ago(longest)),
  );
  for (;;) {
    const [arrival] = await tx
      .select({ noteId: agentArrivals.noteId })
      .from(agentArrivals)
      .innerJoin(notes, and(eq(notes.id, agentArrivals.noteId), isNull(notes.deletedAt)))
      .where(and(waitingFor(agentNoteId), isSettled))
      .orderBy(asc(agentArrivals.createdAt), asc(agentArrivals.noteId))
      .limit(1);
    if (!arrival) return null;
    const { noteId } = arrival;
    // 確かめてから外すまでの間に、索引が新しい値を書いて、その分を取りこぼさないように、ノートを押さえる。
    await tx.select({ id: notes.id }).from(notes).where(eq(notes.id, noteId)).for('key share');
    const own = and(waitingFor(agentNoteId), eq(agentArrivals.noteId, noteId));
    const [values] = await selectValues(tx, trigger).where(own);
    if (values && isDue(trigger, values)) return { noteId, change: changeOf(trigger, values) };
    await tx.delete(agentArrivals).where(own);
  }
}

function changeOf(trigger: NoteTrigger, { before, after }: Values): NoteChange | null {
  if (trigger.event === 'added') return null;
  if (trigger.event === 'edited') return { event: 'edited' };
  const { property } = trigger;
  return { event: 'changed', property, before: before ?? [], after: after ?? [] };
}
