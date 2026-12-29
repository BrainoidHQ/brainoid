import type { PageKind } from '@brainoid/contract';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Queryable } from '../db/client.ts';
import { agentArrivals, agents } from '../db/schema.ts';

/**
 * 人が型を付けたページを、その型を待っているエージェントの列に並べる。働かせるのは、毎分の見回り（agents.ts）。
 * 1つのページで働くのは、エージェントごとに1回だけ。型を付け直しても、もう一度は並ばない。
 */
export async function noteArrival(
  tx: Queryable,
  page: { id: string; projectId: string; kind: PageKind },
  typeKey: string,
): Promise<void> {
  if (page.kind !== 'page') return;
  await tx.execute(sql`
    insert into ${agentArrivals} (agent_id, page_id)
    select ${agents.pageId}, ${page.id}::uuid from ${agents}
    where ${agents.projectId} = ${page.projectId} and ${agents.addedTypeKey} = ${typeKey}
      and not ${agents.isStopped}
    on conflict do nothing
  `);
}

/** まだ始めていない分を、列から外す。 */
export async function forgetArrivals(tx: Queryable, agentPageId: string): Promise<void> {
  await tx
    .delete(agentArrivals)
    .where(and(eq(agentArrivals.agentId, agentPageId), isNull(agentArrivals.startedAt)));
}
