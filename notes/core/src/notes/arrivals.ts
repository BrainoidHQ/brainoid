import { type NoteKind, type NoteTrigger, noteKey, parseTrigger } from '@brainoid/notes-contract';
import { readWhen } from '@brainoid/notes-document';
import type { Queryable } from '@brainoid/shared-server';
import { and, eq, isNotNull, isNull, not, sql } from 'drizzle-orm';
import { agentArrivals, agentRuns, agents } from '../schema.ts';

/**
 * 人が型を付けたか、書き換えたノートを、それを待っているエージェントの列に並べる。
 * 働かせるのは、毎分の見回り（ai/arrivals.ts）。
 */

type Note = { id: string; projectId: string; kind: NoteKind };

/** 1つのノートで働くのは、エージェントごとに1回だけ。型を付け直しても、もう一度は並ばない。 */
export async function recordArrival(tx: Queryable, note: Note, typeKey: string): Promise<void> {
  if (note.kind !== 'note') return;
  await tx.execute(sql`
    insert into ${agentArrivals} (agent_id, note_id)
    select ${agents.noteId}, ${note.id}::uuid from ${agents}
    where ${agents.projectId} = ${note.projectId} and ${agents.addedTypeKey} = ${typeKey}
      and not ${agents.isStopped}
    on conflict do nothing
  `);
}

export interface PropertyChange {
  nameKey: string;
  before: string[];
  after: string[];
}

/** 承認した文章にある、待っているできごと。時刻で働くか、頼まれたときだけ働くなら、null。 */
export function triggerOf(agent: { approvedText: string }): NoteTrigger | null {
  const when = readWhen(agent.approvedText);
  return when === null ? null : parseTrigger(when);
}

/**
 * 変わるたびに並べる。もう並んでいれば、変わる前の値は、最初のまま残す。
 * 待っていた値になったかは、手が止まってから確かめる。消してから入れ直す間の、途中の値で働かないように。
 */
export async function recordChanges(
  tx: Queryable,
  note: Note,
  typeKey: string,
  changes: readonly PropertyChange[],
): Promise<void> {
  if (note.kind !== 'note') return;
  const watching = await tx
    .select({ agentId: agents.noteId, approvedText: agents.approvedText })
    .from(agents)
    .where(
      and(
        eq(agents.projectId, note.projectId),
        eq(agents.watchedTypeKey, typeKey),
        not(agents.isStopped),
      ),
    );
  for (const agent of watching) {
    const before = await valuesBefore(tx, note.id, triggerOf(agent), changes);
    if (before === undefined) continue;
    const createdAt = new Date();
    await tx
      .insert(agentArrivals)
      .values({ agentId: agent.agentId, noteId: note.id, before, createdAt })
      .onConflictDoUpdate({
        target: [agentArrivals.agentId, agentArrivals.noteId],
        set: { before, createdAt, startedAt: null },
        setWhere: isNotNull(agentArrivals.startedAt),
      });
  }
}

/** 待っている欄の、変わる前の値。欄を決めずに待っているならnull。待っていることが起きていなければundefined。 */
async function valuesBefore(
  tx: Queryable,
  noteId: string,
  trigger: NoteTrigger | null,
  changes: readonly PropertyChange[],
): Promise<string[] | null | undefined> {
  if (trigger?.event === 'edited') return null;
  if (!trigger || trigger.event === 'added') return undefined;
  const change = changes.find(({ nameKey }) => nameKey === noteKey(trigger.property));
  return change && !(await isByAgent(tx, noteId, change)) ? change.before : undefined;
}

/** 人が書いたのと同じときに、エージェントが埋めた値か。エージェントが入れるのは、空の欄だけ。 */
async function isByAgent(
  tx: Queryable,
  noteId: string,
  { nameKey, before, after }: PropertyChange,
) {
  if (before.length || !after.length) return false;
  const runs = await tx
    .select({ fills: agentRuns.fills })
    .from(agentRuns)
    .where(and(eq(agentRuns.noteId, noteId), sql`${agentRuns.fills} <> '[]'::jsonb`));
  return runs.some(({ fills }) =>
    fills.some(
      ({ name, values }) =>
        noteKey(name) === nameKey && JSON.stringify(values) === JSON.stringify(after),
    ),
  );
}

/** まだ始めていない分を、列から外す。 */
export async function forgetArrivals(tx: Queryable, agentNoteId: string): Promise<void> {
  await tx
    .delete(agentArrivals)
    .where(and(eq(agentArrivals.agentId, agentNoteId), isNull(agentArrivals.startedAt)));
}
