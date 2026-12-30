import {
  noteKey,
  PEOPLE_MAX,
  type PeopleView,
  type PersonUsage,
  USAGE_DAYS,
} from '@brainoid/contract';
import { and, desc, eq, exists, gt, gte, isNotNull, not, or, type SQL, sql } from 'drizzle-orm';
import { active, DOLLAR } from '../ai/runs.ts';
import { publish } from '../bus.ts';
import type { Database, Queryable } from '../db/client.ts';
import {
  agentRuns,
  dailyRefusals,
  dailyWriting,
  planGrants,
  usernames,
  users,
} from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { today } from '../limits/writing.ts';
import { log } from '../log.ts';
import { stopRenewing } from '../plans/payments.ts';
import { isGoing } from '../plans/plans.ts';
import type { Card } from '../plans/stripe.ts';
import { usernamesOf } from './usernames.ts';
import { type Administration, isAdmin } from './users.ts';

/**
 * 運営する人が、だれが多く使っているかを見て、使いすぎる人の利用を止める。
 *
 * 見せるのは使った量だけで、何を書いたかも、どのプロジェクトにいるかも見せない。
 * 止めても、何も消さない。止まっているかどうかはusers.disabledAtだけで決まり、
 * API（findUser）、同期と保存（isOpenableBy）、エージェント（agentStatus）が、それぞれ確かめる。
 */

/** 使った量を、人ごとに合わせる。使っていない人の行はない。 */
function usageOf(db: Queryable) {
  const sum = (amount: SQL | typeof agentRuns.cost) =>
    sql<number>`coalesce(sum(${amount}), 0)::float8`.mapWith(Number);
  const firstDay = sql`${today} - ${USAGE_DAYS}::int`;
  return {
    // 働いている途中のものは、先に取った上限の分なので、使った量が決まるまで数えない。
    ai: db
      .select({ userId: agentRuns.payerId, amount: sum(agentRuns.cost).as('ai_cost') })
      .from(agentRuns)
      .where(
        and(
          gte(agentRuns.createdAt, sql`now() - make_interval(days => ${USAGE_DAYS})`),
          not(active),
        ),
      )
      .groupBy(agentRuns.payerId)
      .as('ai'),
    writing: db
      .select({
        userId: dailyWriting.userId,
        amount: sum(sql`${dailyWriting.bytes}`).as('written_bytes'),
      })
      .from(dailyWriting)
      .where(gt(dailyWriting.day, firstDay))
      .groupBy(dailyWriting.userId)
      .as('writing'),
    refusals: db
      .select({
        userId: dailyRefusals.userId,
        amount: sum(sql`${dailyRefusals.minutes}`).as('refused_minutes'),
      })
      .from(dailyRefusals)
      .where(gt(dailyRefusals.day, firstDay))
      .groupBy(dailyRefusals.userId)
      .as('refusals'),
  };
}

export async function findPeople(
  db: Queryable,
  policy: Administration,
  view: PeopleView,
  query: string,
): Promise<PersonUsage[]> {
  const { ai, writing, refusals } = usageOf(db);
  const amounts = {
    ai: sql<number>`coalesce(${ai.amount}, 0)`,
    writing: sql<number>`coalesce(${writing.amount}, 0)`,
    refusals: sql<number>`coalesce(${refusals.amount}, 0)`,
  };
  const rows = await db
    .select({
      user: users,
      ...amounts,
      isPaying: sql<boolean>`${exists(
        db
          .select({ one: sql`1` })
          .from(planGrants)
          .where(and(eq(planGrants.userId, users.id), isGoing())),
      )}`,
    })
    .from(users)
    .leftJoin(ai, eq(ai.userId, users.id))
    .leftJoin(writing, eq(writing.userId, users.id))
    .leftJoin(refusals, eq(refusals.userId, users.id))
    .where(
      and(
        view === 'stopped' ? isNotNull(users.disabledAt) : undefined,
        query ? matches(db, query) : undefined,
      ),
    )
    .orderBy(desc(view === 'stopped' ? users.disabledAt : amounts[view]), desc(users.id))
    .limit(PEOPLE_MAX);
  const names = await usernamesOf(
    db,
    rows.map(({ user }) => user.id),
  );
  return rows.map(({ user, isPaying, ...used }) => ({
    id: user.id,
    displayName: user.displayName,
    username: names.get(user.id)?.[0] ?? null,
    email: user.email,
    photoUrl: user.photoUrl,
    plan: isPaying ? 'ai' : 'free',
    isAdmin: isAdmin(user, policy),
    aiDollars: used.ai / DOLLAR,
    writtenBytes: used.writing,
    refusedMinutes: used.refusals,
    stopped: user.disabledAt && {
      at: user.disabledAt.toISOString(),
      reason: user.disabledReason ?? '',
    },
  }));
}

/** ログには番号しか残らないので、番号でも探せるようにする。前に使っていたユーザー名でも見つかる。 */
function matches(db: Queryable, query: string): SQL | undefined {
  const has = (value: SQL | typeof users.email, part: string) =>
    sql`strpos(lower(${value}), lower(${part})) > 0`;
  return or(
    has(users.email, query),
    has(sql`${users.displayName}`, query),
    exists(
      db
        .select({ one: sql`1` })
        .from(usernames)
        .where(
          and(
            eq(usernames.userId, users.id),
            has(sql`${usernames.nameKey}`, noteKey(query.replace(/^@/, ''))),
          ),
        ),
    ),
    eq(users.authUid, query),
    sql`${users.id}::text = ${query}`,
  );
}

const noSuchPerson = () => new AppError('not_found', 'この人は見つかりません。退会したようです');

/**
 * 利用を止める。開いている画面も、頼んだAIの仕事も、その場で止まる。書いたものは、何も消さない。
 * カードの支払いも、次からは止める。Stripeとうまくやり取りできなくても、利用は先に止まる。
 */
export async function stopPerson(
  db: Database,
  policy: Administration,
  card: Card | null,
  operatorId: string,
  userId: string,
  reason: string,
): Promise<void> {
  const isStopped = await db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('no key update');
    if (!user) throw noSuchPerson();
    if (isAdmin(user, policy)) {
      throw new AppError('forbidden', '運営する人の利用は止められません');
    }
    // 運営する人が2人いて、同時に止めても、先の理由を残す。
    if (user.disabledAt) return false;
    await tx
      .update(users)
      .set({ disabledAt: new Date(), disabledReason: reason })
      .where(eq(users.id, userId));
    await tx
      .update(agentRuns)
      .set({ stopRequested: true })
      .where(and(active, or(eq(agentRuns.userId, userId), eq(agentRuns.payerId, userId))));
    await publish(tx, { type: 'person', userId });
    return true;
  });
  if (isStopped) log.warn({ userId, operatorId }, '利用を止めました');
  await stopRenewing(db, card, userId);
}

/** 元に戻す。承認したエージェントも、次の予定から、また働く。 */
export async function restorePerson(
  db: Database,
  operatorId: string,
  userId: string,
): Promise<void> {
  const [restored] = await db
    .update(users)
    .set({ disabledAt: null, disabledReason: null })
    .where(eq(users.id, userId))
    .returning({ id: users.id });
  if (!restored) throw noSuchPerson();
  log.warn({ userId, operatorId }, '止めていた利用を、元に戻しました');
}
