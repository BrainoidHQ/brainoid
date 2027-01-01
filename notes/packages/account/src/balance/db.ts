import { gt, isNull, or, type SQL, sql } from 'drizzle-orm';
import type { Queryable } from '../database.ts';
import { credits } from './schema.ts';

/** 円とドルは、どれも100万倍した整数で持つ。1ドルを250円とすると、100万分の1ドルが、ちょうど100万分の250円になる。 */
export const MICRO = 1_000_000;

export interface Policy {
  /** AIの定価1ドル分の価格（円）。0なら残高を使わず、1人ごとの月の量（monthlyUsd）だけを決める。 */
  yenPerUsd: number;
  /** 登録したときに1回だけ渡す額（円）。 */
  trialYen: number;
  /** 残高を使わないときに、1人が1か月に使える量（ドル）。 */
  monthlyUsd: number;
  /** 自動で動くAIが、1人あたり1日に使える量（ドル）。1日で、月の分を使い切らないようにする。 */
  autoDailyUsd: number;
  /** 全員を合わせた月の上限（ドル）。買った残高は、達しても止めない。 */
  totalMonthlyUsd: number;
  /** そのうち、お試しの分だけを合わせた上限（ドル）。 */
  trialMonthlyUsd: number;
}

export const hasBalance = ({ yenPerUsd }: Policy) => yenPerUsd > 0;
/** 100万分の1ドルの費用を、残高から引くときの円に直す。目安を見せるときに使う。 */
export const toYen = ({ yenPerUsd }: Policy, usd: number) => (usd * yenPerUsd) / MICRO;

/** 月の区切りは、日本時間。 */
export const monthStart = sql`date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo'`;
export const nextMonth = sql`(date_trunc('month', now() at time zone 'Asia/Tokyo') + interval '1 month') at time zone 'Asia/Tokyo'`;

export const dayStart = sql`date_trunc('day', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo'`;

/** まだ使える残高。 */
export const isUsable = (): SQL | undefined =>
  or(isNull(credits.expiresAt), gt(credits.expiresAt, sql`now()`));

const HOLDING = 727_003;
/** 同時に取り置いても、残高や全体の上限を超えないように、1つずつ順に数える。 */
export const lockHolds = (tx: Queryable) =>
  tx.execute(sql`select pg_advisory_xact_lock(${HOLDING})`);
