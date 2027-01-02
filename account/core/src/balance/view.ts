import { and, asc, desc, eq, gt, gte, inArray, lt, or, type SQLWrapper, sql } from 'drizzle-orm';
import type { Queryable } from '../database.ts';
import { cards } from '../payments/schema.ts';
import { PLUS_NOTICE_DAYS } from '../plus/contract.ts';
import { plusEndsAt } from '../plus/plus.ts';
import {
  ACCOUNT_NOTICES,
  type AccountNotice,
  type AiAccount,
  AUTO_LIMIT_YEN,
  type UseLine,
} from './contract.ts';
import { hasBalance, isUsable, MICRO, monthStart, nextMonth, type Policy } from './db.ts';
import { allowanceOf, autoUsed, sum } from './jobs.ts';
import { accounts, credits, jobs } from './schema.ts';

/** 本人に見せる、残高と使いみち。働いている途中の分は、かかった額が決まるまで数えない。 */

const isCharged = (personId: string) =>
  and(eq(jobs.personId, personId), eq(jobs.state, 'charged'), gt(jobs.yen, 0));

export async function viewAccount(
  db: Queryable,
  policy: Policy,
  personId: string,
): Promise<AiAccount> {
  const [person] = await db.select().from(accounts).where(eq(accounts.personId, personId));
  if (!person) throw new Error('残高の所有者が見つかりません。先に openAccount を呼んでください');
  if (!hasBalance(policy)) {
    const { limit, used } = await allowanceOf(db, policy, person.marks);
    const { rows } = await db.execute<{ at: Date }>(sql`select ${nextMonth} as at`);
    return {
      kind: 'allowance',
      used: limit > 0 ? Math.min(1, used / limit) : 1,
      resetsAt: new Date(rows[0]?.at ?? 0).toISOString(),
    };
  }
  const left = await db
    .select()
    .from(credits)
    .where(and(eq(credits.personId, personId), gt(credits.remaining, 0), isUsable()))
    .orderBy(asc(credits.kind), asc(credits.expiresAt), asc(credits.id));
  const month = await db
    .select({
      product: jobs.product,
      use: jobs.use,
      isAuto: jobs.isAuto,
      yen: sum(jobs.yen).as('yen'),
    })
    .from(jobs)
    .where(and(isCharged(personId), gte(jobs.createdAt, monthStart)))
    .groupBy(jobs.product, jobs.use, jobs.isAuto)
    .orderBy(desc(sql`yen`));
  const yenOf = (rows: readonly { remaining: number }[]) =>
    rows.reduce((total, { remaining }) => total + remaining, 0) / MICRO;
  return {
    kind: 'balance',
    yen: yenOf(left),
    given: left.flatMap((credit) =>
      credit.kind === 'deposit'
        ? []
        : [
            {
              kind: credit.kind,
              yen: credit.remaining / MICRO,
              expiresAt: credit.expiresAt?.toISOString() ?? null,
            },
          ],
    ),
    bought: yenOf(left.filter(({ kind }) => kind === 'deposit')),
    month: month.map((row) => ({ ...row, yen: row.yen / MICRO })),
    auto: {
      limitYen: person.autoLimit ?? AUTO_LIMIT_YEN,
      usedYen: (await autoUsed(db, personId)) / MICRO,
    },
  };
}

/** 新しい順に、残高から引いた1回ずつ。placeは、製品の側が入れる。 */
export async function listUses(
  db: Queryable,
  personId: string,
  /** 前に受け取った、最後の行。 */
  after: { at: Date; id: string } | null,
  limit: number,
): Promise<Omit<UseLine, 'place'>[]> {
  const rows = await db
    .select()
    .from(jobs)
    .where(
      and(
        isCharged(personId),
        after
          ? or(
              lt(jobs.createdAt, after.at),
              and(eq(jobs.createdAt, after.at), lt(jobs.jobId, after.id)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(jobs.createdAt), desc(jobs.jobId))
    .limit(limit);
  return rows.map(({ jobId, product, use, isAuto, yen, createdAt }) => ({
    id: jobId,
    product,
    use,
    isAuto,
    yen: yen / MICRO,
    at: createdAt.toISOString(),
  }));
}

/** この人が払った仕事の、引いた額（円）。ほかの人が払ったものは入らない。 */
export async function chargesOf(
  db: Queryable,
  personId: string,
  product: string,
  jobIds: readonly string[],
): Promise<Map<string, number>> {
  if (!jobIds.length) return new Map();
  const rows = await db
    .select({ jobId: jobs.jobId, yen: jobs.yen })
    .from(jobs)
    .where(and(isCharged(personId), eq(jobs.product, product), inArray(jobs.jobId, [...jobIds])));
  return new Map(rows.map(({ jobId, yen }) => [jobId, yen / MICRO]));
}

// ---- 自動で動くAIの上限 ----

export async function setAutoLimit(db: Queryable, personId: string, yen: number): Promise<void> {
  await db
    .update(accounts)
    .set({ autoLimit: yen, autoAt: null })
    .where(eq(accounts.personId, personId));
}

// ---- 知らせ ----

/** Plusが終わったことを、これだけ過ぎてから来た人には、もう知らせない。 */
const ENDED_DAYS = 30;

/** まだ本人が見ていない知らせ。先に伝えたい順に並んでいる（ACCOUNT_NOTICES）。 */
export async function noticeOf(db: Queryable, personId: string): Promise<AccountNotice | null> {
  const isNew = (at: SQLWrapper, seenAt: SQLWrapper) =>
    sql<boolean>`coalesce(${at} > coalesce(${seenAt}, '-infinity'), false)`;
  const { lowAt, autoAt, seenAt, plusSeenAt } = accounts;
  const days = (count: number) => sql`make_interval(days => ${count}::int)`;
  const endsSoonAt = sql`${plusEndsAt} - ${days(PLUS_NOTICE_DAYS)}`;
  const [row] = await db
    .select({
      low: isNew(lowAt, seenAt),
      auto: sql<boolean>`${isNew(autoAt, seenAt)} and ${autoAt} >= ${monthStart}`,
      plusFailing: sql<boolean>`${isNew(endsSoonAt, plusSeenAt)}
        and ${cards.state} is not distinct from 'failing'`,
      plusEnding: sql<boolean>`${isNew(endsSoonAt, plusSeenAt)}
        and ${endsSoonAt} <= now() and ${plusEndsAt} > now()`,
      plusEnded: sql<boolean>`${isNew(plusEndsAt, plusSeenAt)}
        and ${plusEndsAt} between now() - ${days(ENDED_DAYS)} and now()`,
    })
    .from(accounts)
    .leftJoin(cards, eq(cards.personId, accounts.personId))
    .where(eq(accounts.personId, personId));
  return ACCOUNT_NOTICES.find((notice) => row?.[notice]) ?? null;
}

/** 見た知らせを、もう出さない。残高とPlusは別々に覚え、まだ見ていないほうまで消さない。 */
export async function dismissNotice(
  db: Queryable,
  personId: string,
  notice: AccountNotice,
): Promise<void> {
  const isPlus = notice.startsWith('plus');
  await db
    .update(accounts)
    .set(isPlus ? { plusSeenAt: sql`now()` } : { seenAt: sql`now()` })
    .where(eq(accounts.personId, personId));
}
