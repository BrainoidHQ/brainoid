import type { Product, SignInProvider } from '@brainoid/shared-contract';
import { index, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { v7 as uuidv7 } from 'uuid';
import { account } from '../database.ts';

/** ログインの表。ブラウザに渡した文字は、元に戻せない形だけを残すので、ここが漏れても、ログインには使えない。 */

const time = () => timestamp({ withTimezone: true, mode: 'date' });

/**
 * ブラウザ1つ分のログイン。どの製品のログインも、ここにつながる。消すと、全部の製品で切れる。
 * まだ登録していない人の分もある。その人は、招待を受けるか、規約に同意すると登録される。
 */
export const logins = account.table(
  'logins',
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    /** だれのログインか。ログインのサービスが決めた番号。 */
    uid: text().notNull(),
    provider: text().$type<SignInProvider>().notNull(),
    /** ここから下は、サービスが確かめた、本人の情報。同じ人のログインは、いつも同じ中身にそろえる。 */
    email: text(),
    displayName: text().notNull(),
    photoUrl: text(),
    /** 最後にログインの操作をした時刻。取り返しのつかない操作の前に確かめる。 */
    signedInAt: time().notNull(),
    /** どの端末かを、本人が見分けるための文字。 */
    device: text().notNull(),
    createdAt: time().notNull().defaultNow(),
    /** 最後に使った時刻。1時間に1度だけ直す。 */
    seenAt: time().notNull().defaultNow(),
  },
  (table) => [index('logins_uid_idx').on(table.uid), index('logins_seen_at_idx').on(table.seenAt)],
);

const ofLogin = () =>
  uuid()
    .notNull()
    .references(() => logins.id, { onDelete: 'cascade' });

/** 製品ごとのログイン。渡した製品のアドレスでしか使えない。 */
export const sessions = account.table(
  'sessions',
  {
    tokenHash: text().primaryKey(),
    loginId: ofLogin(),
    product: text().$type<Product>().notNull(),
    createdAt: time().notNull().defaultNow(),
  },
  (table) => [index('sessions_login_idx').on(table.loginId)],
);

/** 1回だけ、短い間だけ使える引換券。使うと消える。 */
export const passes = account.table(
  'passes',
  {
    tokenHash: text().primaryKey(),
    loginId: ofLogin(),
    /** 何と引き換えるか。ほかのことには使えない。 */
    purpose: text().notNull(),
    /** 頼んだブラウザだけが知っている文字の、元に戻せない形（PKCE）。 */
    challenge: text(),
    expiresAt: time().notNull(),
  },
  (table) => [
    index('passes_login_idx').on(table.loginId),
    index('passes_expires_at_idx').on(table.expiresAt),
  ],
);
