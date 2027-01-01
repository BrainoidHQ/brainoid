import type { NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import { type PgDatabase, pgSchema } from 'drizzle-orm/pg-core';

/**
 * Accountの表の置き場所。製品の表とは分けて、accountスキーマに置く。製品の表への参照は持たず、番号だけを残す。
 * いつか別のデータベースに移せるように、製品の側も、この表を直接は触らない（index.ts の関数を通す）。
 */
export const account = pgSchema('account');

/** 呼ぶ側のデータベースか、その取引。製品の記録と同じ取引で呼べば、どちらか片方だけが残ることはない。 */
// biome-ignore lint/suspicious/noExplicitAny: どの製品の表を知っている接続でもよい。
export type Queryable = PgDatabase<NodePgQueryResultHKT, any, any>;
