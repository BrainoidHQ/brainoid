import type { Queryable } from '@brainoid/shared-server';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import { dailyWriting } from '../people/schema.ts';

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
  // 2つのノートで同時に数えても、互いに待ち合わないように、同じ順に書く。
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

/** 退会した人の分を、登録し直すまで預けておく番号。ログインの番号のハッシュから作るので、だれのものかはわからない。 */
const waitingFor = (authUid: string) =>
  sql`left(encode(sha256(convert_to(${authUid}, 'UTF8')), 'hex'), 32)::uuid`;

type Writer = { id: string; authUid: string };
const handOver = (from: string | SQL, to: string | SQL) => sql`
  with moved as (
    delete from ${dailyWriting} where user_id = ${from} and day = ${today} returning day, bytes
  )
  insert into ${dailyWriting} (user_id, day, bytes) select ${to}, day, bytes from moved
  on conflict (user_id, day) do update set bytes = ${dailyWriting.bytes} + excluded.bytes`;

/**
 * 退会した人が今日書いた量を残す。残さないと、退会と登録を繰り返すだけで、1日の上限がなくなってしまう。
 * 書いた量を数えているほかの処理と待ち合わないように、退会が済んでから呼ぶ。
 */
export const keepWriting = (db: Queryable, { id, authUid }: Writer) =>
  db.execute(handOver(id, waitingFor(authUid)));

/** 今日のうちに登録し直した人に、退会する前に書いた量を戻す。 */
export const takeWritingBack = (db: Queryable, { id, authUid }: Writer) =>
  db.execute(handOver(waitingFor(authUid), id));

export async function writtenToday(db: Queryable, userId: string): Promise<number> {
  const [row] = await db
    .select({ bytes: dailyWriting.bytes })
    .from(dailyWriting)
    .where(and(eq(dailyWriting.userId, userId), eq(dailyWriting.day, today)));
  return row?.bytes ?? 0;
}
