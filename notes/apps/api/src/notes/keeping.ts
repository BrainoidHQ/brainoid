import { and, eq, type SQL } from 'drizzle-orm';
import { publish } from '../bus.ts';
import type { Queryable } from '../db/client.ts';
import { notes } from '../db/schema.ts';

/** 通常のノートにする。もともと通常なら、何も起きない。 */
export async function keepNotes(tx: Queryable, where: SQL | undefined): Promise<void> {
  const kept = await tx
    .update(notes)
    .set({ isProvisional: false })
    .where(and(eq(notes.isProvisional, true), where))
    .returning({ id: notes.id });
  for (const { id } of kept) await publish(tx, { type: 'note', noteId: id });
}
