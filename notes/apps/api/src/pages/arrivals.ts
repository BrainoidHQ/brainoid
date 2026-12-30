import { type PageKind, type PageTrigger, pageKey, parseTrigger } from '@brainoid/contract';
import { readWhen } from '@brainoid/document';
import { and, eq, isNotNull, isNull, not, sql } from 'drizzle-orm';
import type { Queryable } from '../db/client.ts';
import { agentArrivals, agentRuns, agents } from '../db/schema.ts';

/**
 * 人が型を付けたか、書き換えたページを、それを待っているエージェントの列に並べる。
 * 働かせるのは、毎分の見回り（ai/arrivals.ts）。
 */

type Page = { id: string; projectId: string; kind: PageKind };

/** 1つのページで働くのは、エージェントごとに1回だけ。型を付け直しても、もう一度は並ばない。 */
export async function noteArrival(tx: Queryable, page: Page, typeKey: string): Promise<void> {
  if (page.kind !== 'page') return;
  await tx.execute(sql`
    insert into ${agentArrivals} (agent_id, page_id)
    select ${agents.pageId}, ${page.id}::uuid from ${agents}
    where ${agents.projectId} = ${page.projectId} and ${agents.addedTypeKey} = ${typeKey}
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
export function triggerOf(agent: { approvedText: string }): PageTrigger | null {
  const when = readWhen(agent.approvedText);
  return when === null ? null : parseTrigger(when);
}

/**
 * 変わるたびに並べる。もう並んでいれば、変わる前の値は、最初のまま残す。
 * 待っていた値になったかは、手が止まってから確かめる。消してから入れ直す間の、途中の値で働かないように。
 */
export async function noteChanges(
  tx: Queryable,
  page: Page,
  typeKey: string,
  changes: readonly PropertyChange[],
): Promise<void> {
  if (page.kind !== 'page') return;
  const watching = await tx
    .select({ agentId: agents.pageId, approvedText: agents.approvedText })
    .from(agents)
    .where(
      and(
        eq(agents.projectId, page.projectId),
        eq(agents.watchedTypeKey, typeKey),
        not(agents.isStopped),
      ),
    );
  for (const agent of watching) {
    const before = await valuesBefore(tx, page.id, triggerOf(agent), changes);
    if (before === undefined) continue;
    const createdAt = new Date();
    await tx
      .insert(agentArrivals)
      .values({ agentId: agent.agentId, pageId: page.id, before, createdAt })
      .onConflictDoUpdate({
        target: [agentArrivals.agentId, agentArrivals.pageId],
        set: { before, createdAt, startedAt: null },
        setWhere: isNotNull(agentArrivals.startedAt),
      });
  }
}

/** 待っている欄の、変わる前の値。欄を決めずに待っているならnull。待っていることが起きていなければundefined。 */
async function valuesBefore(
  tx: Queryable,
  pageId: string,
  trigger: PageTrigger | null,
  changes: readonly PropertyChange[],
): Promise<string[] | null | undefined> {
  if (trigger?.event === 'edited') return null;
  if (!trigger || trigger.event === 'added') return undefined;
  const change = changes.find(({ nameKey }) => nameKey === pageKey(trigger.property));
  return change && !(await isByAgent(tx, pageId, change)) ? change.before : undefined;
}

/** 人が書いたのと同じときに、エージェントが埋めた値か。エージェントが入れるのは、空の欄だけ。 */
async function isByAgent(
  tx: Queryable,
  pageId: string,
  { nameKey, before, after }: PropertyChange,
) {
  if (before.length || !after.length) return false;
  const runs = await tx
    .select({ fills: agentRuns.fills })
    .from(agentRuns)
    .where(and(eq(agentRuns.pageId, pageId), sql`${agentRuns.fills} <> '[]'::jsonb`));
  return runs.some(({ fills }) =>
    fills.some(
      ({ name, values }) =>
        pageKey(name) === nameKey && JSON.stringify(values) === JSON.stringify(after),
    ),
  );
}

/** まだ始めていない分を、列から外す。 */
export async function forgetArrivals(tx: Queryable, agentPageId: string): Promise<void> {
  await tx
    .delete(agentArrivals)
    .where(and(eq(agentArrivals.agentId, agentPageId), isNull(agentArrivals.startedAt)));
}
