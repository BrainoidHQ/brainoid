import { and, isNotNull, type SQL } from 'drizzle-orm';
import { publish } from '../bus.ts';
import type { Queryable } from '../db/client.ts';
import { pages } from '../db/schema.ts';

/** 通常のページにする。もともと通常なら、何も起きない。 */
export async function keepPages(tx: Queryable, where: SQL | undefined): Promise<void> {
  const kept = await tx
    .update(pages)
    .set({ provisionalRunId: null })
    .where(and(isNotNull(pages.provisionalRunId), where))
    .returning({ id: pages.id });
  for (const { id } of kept) await publish(tx, { type: 'page', pageId: id });
}
