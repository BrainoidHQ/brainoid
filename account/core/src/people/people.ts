import {
  PEOPLE_MAX,
  type PeopleView,
  type PersonUsage,
  USAGE_DAYS,
} from '@brainoid/account-contract';
import { nameKey } from '@brainoid/shared-contract';
import type { Database, Queryable } from '@brainoid/shared-server';
import { AppError, log } from '@brainoid/shared-server';
import { and, desc, eq, exists, gt, isNotNull, or, type SQL, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { publish } from '../bus.ts';
import type { Administration, BalanceEnv } from '../env.ts';
import {
  balancesOf,
  type Cashier,
  freezeAccount,
  grant,
  hasBalance,
  MICRO,
  plusOf,
  stopRenewing,
  unfreezeAccount,
} from '../index.ts';
import { today } from '../limits/writing.ts';
import { ensureAccount, policyOf } from './balance.ts';
import { dailyRefusals, dailyWriting, usernames, users } from './schema.ts';
import { usernamesOf } from './usernames.ts';
import { isAdmin, NOT_DISABLED, type User } from './users.ts';

/**
 * 運営する人が、だれが多く使っているかを見て、使いすぎる人の利用を止める。
 *
 * 見せるのは使った量だけで、何を書いたかも、どのプロジェクトにいるかも見せない。
 * 止めても、何も消さない。止まっているかどうかはusers.disabledAtだけで決まり、
 * API（findUser）、同期と保存（isOpenableBy）、エージェント（agentStatus）が、それぞれ確かめる。
 */

/** 製品の仕事のうち、外から受け取るもの。Accountは、製品が何をしているかを知らない。 */
export interface ProductWork {
  /** 使ったAIの費用（100万分の1ドル）を、人ごとに合わせる問い合わせ。使っていない人の行はない。 */
  aiUsage(db: Queryable, days: number): AiUsage;
  /** この人が頼んだ仕事を、すべてやめさせる。利用を止めるのと同じ取引の中で呼ぶ。 */
  stopWork: StopWork;
}
export type StopWork = (tx: Queryable, userId: string) => Promise<void>;
export type AiUsage = ReturnType<typeof sumByPerson>;

/** 人ごとの合計の形。製品が、自分の表から作る。 */
export const sumByPerson = (
  db: Queryable,
  table: PgTable,
  { userId, amount, where }: { userId: PgColumn; amount: PgColumn | SQL; where: SQL | undefined },
) =>
  db
    .select({ userId: sql<string>`${userId}`.as('user_id'), amount: sum(amount).as('amount') })
    .from(table)
    .where(where)
    .groupBy(userId)
    .as('ai');

const sum = (amount: SQL | PgColumn) =>
  sql<number>`coalesce(sum(${amount}), 0)::float8`.mapWith(Number);

/** 使った量を、人ごとに合わせる。使っていない人の行はない。 */
function usageOf(db: Queryable) {
  const firstDay = sql`${today} - ${USAGE_DAYS}::int`;
  return {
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
  env: Administration & BalanceEnv,
  { aiUsage }: Pick<ProductWork, 'aiUsage'>,
  view: PeopleView,
  query: string,
): Promise<PersonUsage[]> {
  const ai = aiUsage(db, USAGE_DAYS);
  const { writing, refusals } = usageOf(db);
  const amounts = {
    ai: sql<number>`coalesce(${ai.amount}, 0)`,
    writing: sql<number>`coalesce(${writing.amount}, 0)`,
    refusals: sql<number>`coalesce(${refusals.amount}, 0)`,
  };
  const rows = await db
    .select({
      user: users,
      ...amounts,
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
  const ids = rows.map(({ user }) => user.id);
  const names = await usernamesOf(db, ids);
  const balances = hasBalance(policyOf(env)) ? await balancesOf(db, ids) : null;
  const plus = await plusOf(db, ids);
  const plusHere = (id: string) => {
    const one = plus.get(id);
    return one?.isActive ? { endsAt: one.endsAt } : null;
  };
  return rows.map(({ user, ...used }) => ({
    id: user.id,
    displayName: user.displayName,
    username: names.get(user.id)?.[0] ?? null,
    email: user.email,
    photoUrl: user.photoUrl,
    balanceYen: balances && (balances.get(user.id) ?? 0),
    plus: plusHere(user.id),
    isAdmin: isAdmin(user, env),
    aiDollars: used.ai / MICRO,
    writtenBytes: used.writing,
    refusedMinutes: used.refusals,
    stopped: user.disabledAt && {
      at: user.disabledAt.toISOString(),
      reason: user.disabledReason ?? '',
      until: user.disabledUntil?.toISOString() ?? null,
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
            has(sql`${usernames.nameKey}`, nameKey(query.replace(/^@/, ''))),
          ),
        ),
    ),
    eq(users.authUid, query),
    sql`${users.id}::text = ${query}`,
  );
}

const noSuchPerson = () =>
  new AppError('not_found', 'この利用者は見つかりません。退会した可能性があります');

export interface StopDependencies extends Pick<ProductWork, 'stopWork'> {
  db: Database;
  env: Administration & BalanceEnv;
  cashier: Cashier | null;
}

/**
 * 利用を止める。開いている画面も、頼んだAIの仕事も、その場で止まる。書いたものは、何も消さない。
 * 残高は減らさず、使えなくするだけ。会費の次の引き落としも止める。
 */
export async function stopPerson(
  { db, env, cashier, stopWork }: StopDependencies,
  operatorId: string,
  userId: string,
  reason: string,
): Promise<void> {
  const isStopped = await db.transaction(async (tx) => {
    const user = await holdPerson(tx, userId);
    if (isAdmin(user, env)) {
      throw new AppError('forbidden', '運営者の利用は停止できません');
    }
    // 運営する人が2人いて、同時に止めても、先の理由を残す。自動で止めた人なら、戻らないように止め直す。
    if (user.disabledAt && !user.disabledUntil) return false;
    // 残高の持ち主でなければ、止めた印を残せない。申し込みの途中の人に、払う画面を開いてしまう。
    await ensureAccount(tx, env, userId);
    await disable(tx, stopWork, userId, reason, null);
    return true;
  });
  if (isStopped) log.warn({ userId, operatorId }, '利用を停止しました');
  await stopRenewing(db, cashier, userId);
}

export async function holdPerson(tx: Queryable, userId: string): Promise<User> {
  const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('no key update');
  if (!user) throw noSuchPerson();
  return user;
}

/** 利用を止める。untilがあれば、その時刻に、自動で元に戻る。 */
export async function disable(
  tx: Queryable,
  stopWork: StopWork,
  userId: string,
  reason: string,
  until: Date | null,
): Promise<void> {
  await tx
    .update(users)
    .set({ disabledAt: new Date(), disabledReason: reason, disabledUntil: until })
    .where(eq(users.id, userId));
  await stopWork(tx, userId);
  await freezeAccount(tx, userId);
  await publish(tx, { type: 'person', userId });
}

/** 元に戻す。承認したエージェントも、次の予定から、また働く。 */
export async function restorePerson(
  db: Database,
  operatorId: string,
  userId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [restored] = await tx
      .update(users)
      .set(NOT_DISABLED)
      .where(eq(users.id, userId))
      .returning({ id: users.id });
    if (!restored) throw noSuchPerson();
    await unfreezeAccount(tx, userId);
  });
  log.warn({ userId, operatorId }, '停止していた利用を再開しました');
}

/** 1人の残高を足す。お礼や、間違って減った分を戻すときに使う。もらった残高になり、期限が付く。 */
export async function giveBalance(
  db: Database,
  env: BalanceEnv,
  operatorId: string,
  userId: string,
  yen: number,
): Promise<void> {
  if (!hasBalance(policyOf(env))) {
    throw new AppError('bad_request', 'このサーバーは残高を使わない設定になっています');
  }
  await db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('key share');
    if (!user) throw noSuchPerson();
    await ensureAccount(tx, env, userId);
    await grant(tx, { personId: userId, kind: 'gift', yen });
  });
  log.warn({ userId, operatorId, yen }, '残高を追加しました');
}
