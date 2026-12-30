import { and, eq, sql } from 'drizzle-orm';
import type { Queryable } from '../db/client.ts';
import { dailyWriting } from '../db/schema.ts';

/**
 * 1人が1日に書いた量。データベースの大きさは、一度増えると戻せないので、日をまたいでも効くように表で数える。
 * 数えるのは、履歴の版を作るとき。打つたびに数えると、保存が2倍の重さになる。
 */

/** 日付は、日本時間で変わる。 */
export const today = sql`(now() at time zone 'Asia/Tokyo')::date`;

export async function recordWriting(
  tx: Queryable,
  written: ReadonlyMap<string, number>,
): Promise<void> {
  // 2つのページで同時に数えても、互いに待ち合わないように、同じ順に書く。
  const rows = [...written].sort(([a], [b]) => (a < b ? -1 : 1));
  if (!rows.length) return;
  await tx
    .insert(dailyWriting)
    .values(rows.map(([userId, bytes]) => ({ userId, day: today, bytes })))
    .onConflictDoUpdate({
      target: [dailyWriting.userId, dailyWriting.day],
      set: { bytes: sql`${dailyWriting.bytes} + excluded.bytes` },
    });
}

export async function writtenToday(db: Queryable, userId: string): Promise<number> {
  const [row] = await db
    .select({ bytes: dailyWriting.bytes })
    .from(dailyWriting)
    .where(and(eq(dailyWriting.userId, userId), eq(dailyWriting.day, today)));
  return row?.bytes ?? 0;
}
