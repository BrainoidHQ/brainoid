import { PAUSABLE } from '@brainoid/account-contract';
import { createdAt, id, time } from '@brainoid/shared-server';
import { bigint, date, index, integer, pgTable, primaryKey, text, uuid } from 'drizzle-orm/pg-core';

/**
 * 利用者の表。どの製品の表も、利用者を外部キーで指す。
 * ほかの表と違い、はじめからある `public` に置いたままにしている。
 */

export const users = pgTable('users', {
  id: id(),
  /** Identity Platformが発行する、変わらない利用者番号。 */
  authUid: text().notNull().unique('users_auth_uid_unique'),
  /** 本人のものと確かめられたものだけ。GitHubなどで登録した人は、空のことがある。 */
  email: text(),
  displayName: text().notNull(),
  photoUrl: text(),
  createdAt: createdAt(),
  /** 入っていれば、運営する人が利用を止めている（people/people.ts）。 */
  disabledAt: time(),
  /** 止めた理由。止められた本人に見せる。 */
  disabledReason: text(),
  /** 自動で止めたとき（guard/suspending.ts）に、元に戻る時刻。運営する人が止めたなら空で、自動では戻らない。 */
  disabledUntil: time(),
});

/** 利用規約とプライバシーポリシーに、いつ、どの版で同意したか（people/terms.ts）。 */
export const agreements = pgTable(
  'agreements',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    version: date().notNull(),
    agreedAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.version] })],
);

/**
 * ユーザー名と、使っている人。サービス全体で重ならない。名前を変えても前の名前は残し、
 * ほかの人には渡さない。書き終えた本文の `[[名前.icon]]` に、同じ人の顔が出続けるようにするため。
 */
export const usernames = pgTable(
  'usernames',
  {
    nameKey: text().primaryKey(),
    name: text().notNull(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    chosenAt: createdAt(),
  },
  (table) => [index('usernames_user_id_idx').on(table.userId, table.chosenAt)],
);

/**
 * 退会した人が使っていたユーザー名。共同のノートに残る `@名前` に、ほかの人がなりすませないようにする。
 * 本名かもしれないので、名前もだれのものだったかも残さず、ハッシュだけを残す。
 */
export const retiredUsernames = pgTable('retired_usernames', {
  nameHash: text().primaryKey(),
  retiredAt: createdAt(),
});

/** 運営する人が、いま止めている機能（guard/pauses.ts）。元に戻すと、行が消える。 */
export const pauses = pgTable('pauses', {
  what: text({ enum: PAUSABLE }).primaryKey(),
  pausedBy: uuid().references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
});

/**
 * 1人が1日に書いた量（limits/writing.ts）。上限に使うのはその日の分だけ。
 * 運営する人が、多く書いている人を見分けられるように、30日残す。退会した人の分は、1日1回の片付けで消す。
 * その日の分だけは、登録し直したときに数えるので、だれのものかわからない番号に替えて、次の日まで残す。
 * 利用者の表とはつながない。書き込むたびに利用者の行を押さえると、退会と待ち合って止まることがある。
 */
export const dailyWriting = pgTable(
  'daily_writing',
  {
    userId: uuid().notNull(),
    /** 日本時間の日付。 */
    day: date().notNull(),
    bytes: bigint({ mode: 'number' }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.day] })],
);

/** 上限に届いた人を断った時間（limits/refusals.ts）。1分の間に何度断っても、1と数える。30日残す。 */
export const dailyRefusals = pgTable(
  'daily_refusals',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** 日本時間の日付。 */
    day: date().notNull(),
    minutes: integer().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.day] })],
);
