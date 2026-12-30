import {
  isAwaited,
  type PageChange,
  type PageTrigger,
  pageKey,
  patienceFor,
} from '@brainoid/contract';
import { and, asc, eq, exists, isNull, lte, not, or, sql } from 'drizzle-orm';
import type { Queryable } from '../db/client.ts';
import { agentArrivals, links, pageProperties, pages } from '../db/schema.ts';
import { TYPES } from '../pages/pages.ts';

/** ページに起きたことを待つエージェントの、番を待っているページ。並べるのは、索引を作るとき（pages/arrivals.ts）。 */

const waitingFor = (agentPageId: string) =>
  and(eq(agentArrivals.agentId, agentPageId), isNull(agentArrivals.startedAt));

/** 待っている欄の、変わる前と、いまの値。 */
const selectValues = (db: Queryable, trigger: PageTrigger | null) =>
  db
    .select({ before: agentArrivals.before, after: pageProperties.values })
    .from(agentArrivals)
    .innerJoin(pages, and(eq(pages.id, agentArrivals.pageId), isNull(pages.deletedAt)))
    .leftJoin(
      pageProperties,
      and(
        eq(pageProperties.pageId, agentArrivals.pageId),
        eq(
          pageProperties.nameKey,
          trigger && 'property' in trigger ? pageKey(trigger.property) : '',
        ),
      ),
    );

type Values = { before: string[] | null; after: string[] | null };

const isDue = (trigger: PageTrigger | null, { before, after }: Values) =>
  !trigger || !('property' in trigger) || isAwaited(trigger, before ?? [], after ?? []);

export async function countWaiting(
  db: Queryable,
  agentPageId: string,
  trigger: PageTrigger | null,
): Promise<number> {
  const rows = await selectValues(db, trigger).where(waitingFor(agentPageId));
  return rows.filter((row) => isDue(trigger, row)).length;
}

const ago = (minutes: number) => sql`now() - make_interval(mins => ${minutes})`;

/** 手が止まったページを、古いものから1つ選ぶ。待っていたことが起きていなければ、列から外す。 */
export async function nextArrival(
  tx: Queryable,
  agentPageId: string,
  trigger: PageTrigger,
): Promise<{ pageId: string; change: PageChange | null } | null> {
  const typed = tx
    .select({ one: sql`1` })
    .from(links)
    .where(
      and(
        eq(links.sourceId, agentArrivals.pageId),
        eq(links.targetKey, pageKey(trigger.type)),
        sql`${links.relationKey} in ${TYPES}`,
      ),
    );
  // 待っている間に型を外したページは、列からも外す。付け直せば、また並ぶ。
  await tx.delete(agentArrivals).where(and(waitingFor(agentPageId), not(exists(typed))));

  const { settled, longest } = patienceFor(trigger);
  const isSettled = or(
    lte(pages.updatedAt, ago(settled)),
    lte(agentArrivals.createdAt, ago(longest)),
  );
  for (;;) {
    const [arrival] = await tx
      .select({ pageId: agentArrivals.pageId })
      .from(agentArrivals)
      .innerJoin(pages, and(eq(pages.id, agentArrivals.pageId), isNull(pages.deletedAt)))
      .where(and(waitingFor(agentPageId), isSettled))
      .orderBy(asc(agentArrivals.createdAt), asc(agentArrivals.pageId))
      .limit(1);
    if (!arrival) return null;
    const { pageId } = arrival;
    // 確かめてから外すまでの間に、索引が新しい値を書いて、その分を取りこぼさないように、ページを押さえる。
    await tx.select({ id: pages.id }).from(pages).where(eq(pages.id, pageId)).for('key share');
    const own = and(waitingFor(agentPageId), eq(agentArrivals.pageId, pageId));
    const [values] = await selectValues(tx, trigger).where(own);
    if (values && isDue(trigger, values)) return { pageId, change: changeOf(trigger, values) };
    await tx.delete(agentArrivals).where(own);
  }
}

function changeOf(trigger: PageTrigger, { before, after }: Values): PageChange | null {
  if (trigger.event === 'added') return null;
  if (trigger.event === 'edited') return { event: 'edited' };
  const { property } = trigger;
  return { event: 'changed', property, before: before ?? [], after: after ?? [] };
}
