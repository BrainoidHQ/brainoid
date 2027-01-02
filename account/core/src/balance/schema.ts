import { CREDIT_KINDS } from '@brainoid/account-contract';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { v7 as uuidv7 } from 'uuid';
import { account } from '../database.ts';

/** AIの残高の表。 */

const id = () =>
  uuid()
    .primaryKey()
    .$defaultFn(() => uuidv7());
const time = () => timestamp({ withTimezone: true, mode: 'date' });
const createdAt = () => time().notNull().defaultNow();
/** 100万分の1円か、100万分の1ドル。1回の費用は1円に満たないことが多いので、端数まで残す。 */
const micro = () => bigint({ mode: 'number' });

export const creditKind = account.enum('credit_kind', CREDIT_KINDS);
/** refundは、買った残高を、カードに返した分。closeは、退会で消えた分。 */
export const entryKind = account.enum('entry_kind', ['grant', 'use', 'expire', 'refund', 'close']);
/** heldは取り置き中。chargedは引いた。waivedは、こちらの不具合で失敗したので、引かなかった。 */
export const jobState = account.enum('job_state', ['held', 'charged', 'waived']);

/** 人ごとの残高の持ち主。退会しても残る。お金の記録は、消さないため。 */
export const accounts = account.table(
  'accounts',
  {
    personId: uuid().primaryKey(),
    /**
     * ログインの番号から作った、元に戻せない印。退会して登録し直した人に、お試しを2度渡さないために使う。
     * 1人が、いくつかのサービスでログインすることもあるので、いくつでも持てる。1つでも重なれば、同じ人とみなす。
     */
    marks: text().array().notNull(),
    /** 自動で動くAIが、1か月に使える円。空なら、はじめの値。 */
    autoLimit: integer(),
    /** 残高が少なくなった日時と、自動の上限に達した日時。本人がseenAtより前に見たものは、もう知らせない。 */
    lowAt: time(),
    autoAt: time(),
    seenAt: time(),
    /** クーポンでもらった、Brainoid Plusの無料の期間の終わり。会費を払った期間は、ここには入らない（payments/schema.ts）。 */
    plusUntil: time(),
    /** Plusの終わりの知らせを、本人が最後に見た日時。 */
    plusSeenAt: time(),
    /** 運営する人が、利用を止めている。 */
    frozenAt: time(),
    /** 退会した。 */
    closedAt: time(),
    createdAt: createdAt(),
  },
  (table) => [index('accounts_marks_idx').using('gin', table.marks)],
);

/** 残高のもと。お試し、クーポン、入金が、1つずつの行になる。残高は、期限の来ていない行のremainingの合計。 */
export const credits = account.table(
  'credits',
  {
    id: id(),
    personId: uuid()
      .notNull()
      .references(() => accounts.personId),
    kind: creditKind().notNull(),
    amount: micro().notNull(),
    remaining: micro().notNull(),
    /** 何からもらったか。クーポンなら、その番号。 */
    source: text(),
    /** 空なら期限なし。 */
    expiresAt: time(),
    createdAt: createdAt(),
  },
  (table) => [
    index('credits_person_idx').on(table.personId),
    // 同じクーポンや入金を、2度は足さない。
    uniqueIndex('credits_source_idx').on(table.source, table.personId),
    check('credits_remaining_check', sql`${table.remaining} between 0 and ${table.amount}`),
  ],
);

/** AIの仕事1つ分。始める前に上限まで取り置き、終わってから、かかった分に直す。 */
export const jobs = account.table(
  'jobs',
  {
    product: text().notNull(),
    /** 製品の側の、仕事の番号。同じ番号からは、1度しか引かない。 */
    jobId: uuid().notNull(),
    personId: uuid()
      .notNull()
      .references(() => accounts.personId),
    /** 使いみち。言葉は製品が決める。 */
    use: text().notNull(),
    /** 人が頼んだのではなく、自動で動いたか。 */
    isAuto: boolean().notNull(),
    state: jobState().notNull().default('held'),
    /** 取り置いたときの、AIの定価1ドルの価格（円）。残高を使わないサーバーなら0。 */
    price: integer().notNull(),
    usd: micro().notNull(),
    yen: micro().notNull(),
    /** yenのうち、お試しと、もらった分から出す額。残りは、買った分から出す。 */
    trialYen: micro().notNull(),
    giftYen: micro().notNull(),
    /** 一覧の続きを読むときの目印にもするので、JavaScriptの日時と同じ細かさにする。 */
    createdAt: timestamp({ withTimezone: true, mode: 'date', precision: 3 }).notNull().defaultNow(),
    /** これを過ぎた取り置きは、ないものとして数える。製品が途中で落ちても、残高が減ったままにならない。 */
    expiresAt: time().notNull(),
    settledAt: time(),
  },
  (table) => [
    primaryKey({ columns: [table.product, table.jobId] }),
    index('jobs_person_idx').on(table.personId, table.createdAt),
    index('jobs_created_at_idx').on(table.createdAt),
  ],
);

/** 残高の増減。書き足すだけで、直すことも消すこともない（APIの権限でも、できないようにしている）。 */
export const entries = account.table(
  'entries',
  {
    id: id(),
    personId: uuid()
      .notNull()
      .references(() => accounts.personId),
    creditId: uuid()
      .notNull()
      .references(() => credits.id),
    kind: entryKind().notNull(),
    /** 増えたら正、減ったら負。 */
    yen: micro().notNull(),
    product: text(),
    jobId: uuid(),
    createdAt: createdAt(),
  },
  (table) => [
    index('entries_person_idx').on(table.personId, table.createdAt),
    uniqueIndex('entries_job_idx').on(table.product, table.jobId, table.creditId),
  ],
);

/** 残高や、Plusの無料期間を渡すクーポン。運営する人が作り、リンクで渡す。招待を受けていない人の、登録の入口にもなる。 */
export const coupons = account.table(
  'coupons',
  {
    id: id(),
    /** 招待と同じく、コードそのものは残さない。 */
    tokenHash: text().notNull(),
    memo: text().notNull(),
    /** 1人に渡す残高（円）と、Plusを無料で使える月数。渡さないものは0。 */
    yen: integer().notNull(),
    months: integer().notNull().default(0),
    people: integer().notNull(),
    /** 使った人が退会しても、減らさない。 */
    useCount: integer().notNull().default(0),
    /** 作った人の番号。 */
    createdBy: uuid(),
    createdAt: createdAt(),
    expiresAt: time().notNull(),
    revokedAt: time(),
  },
  (table) => [uniqueIndex('coupons_token_hash_idx').on(table.tokenHash)],
);

/** だれがクーポンを使ったか。退会しても残る。登録し直した人に、同じクーポンを2度は使わせない。 */
export const couponUses = account.table(
  'coupon_uses',
  {
    couponId: uuid()
      .notNull()
      .references(() => coupons.id),
    personId: uuid()
      .notNull()
      .references(() => accounts.personId),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.couponId, table.personId] }),
    index('coupon_uses_person_idx').on(table.personId),
  ],
);
