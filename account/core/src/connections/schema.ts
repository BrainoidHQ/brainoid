import type { Service } from '@brainoid/shared-contract';
import { index, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { v7 as uuidv7 } from 'uuid';
import { account } from '../database.ts';

/**
 * 外部のアプリとの連携の表。アプリに渡した文字は、ログインと同じく、元に戻せない形だけを残す。
 * 何を見せるか（プロジェクトなど）は、製品ごとに違うので、製品の側が、つながりの番号と一緒に持つ。
 */

const time = () => timestamp({ withTimezone: true, mode: 'date' });

/** 本人が許可した、外部のアプリ1つ分。消すと、渡した文字も一緒に消えて、すぐに使えなくなる。 */
export const connections = account.table(
  'connections',
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    /** だれのつながりか。ログインのサービスが決めた番号。 */
    uid: text().notNull(),
    /** どの製品を使えるか。ほかの製品には使えない。 */
    product: text().$type<Service>().notNull(),
    clientId: text().notNull(),
    /** 本人が見分けるための名前と、許可したときに戻った場所。本人のパソコンの中なら空。 */
    name: text().notNull(),
    host: text(),
    createdAt: time().notNull().defaultNow(),
    /** 最後に使った時刻。1時間に1度だけ直す。アプリがまだ受け取りに来ていなければ空。 */
    seenAt: time(),
  },
  (table) => [
    index('connections_uid_idx').on(table.uid),
    index('connections_seen_at_idx').on(table.seenAt),
  ],
);

const ofConnection = () =>
  uuid()
    .notNull()
    .references(() => connections.id, { onDelete: 'cascade' });

/** 許可したあとに、URLで渡す引換券。1回だけ、短い間だけ使える。2回使われたらわかるように、使ったあとも残す。 */
export const connectionCodes = account.table(
  'connection_codes',
  {
    codeHash: text().primaryKey(),
    connectionId: ofConnection(),
    redirectUri: text().notNull(),
    /** 頼んだアプリだけが知っている文字の、元に戻せない形（PKCE）。 */
    challenge: text().notNull(),
    expiresAt: time().notNull(),
    usedAt: time(),
  },
  (table) => [
    index('connection_codes_connection_idx').on(table.connectionId),
    index('connection_codes_expires_at_idx').on(table.expiresAt),
  ],
);

/** アプリが、呼ぶたびに付けてくる文字。短い間だけ使える。 */
export const accessTokens = account.table(
  'access_tokens',
  {
    tokenHash: text().primaryKey(),
    connectionId: ofConnection(),
    expiresAt: time().notNull(),
  },
  (table) => [
    index('access_tokens_connection_idx').on(table.connectionId),
    index('access_tokens_expires_at_idx').on(table.expiresAt),
  ],
);

/** 新しいaccess_tokensと引き換える文字。使うたびに、新しいものに替わる。 */
export const refreshTokens = account.table(
  'refresh_tokens',
  {
    tokenHash: text().primaryKey(),
    connectionId: ofConnection(),
    createdAt: time().notNull().defaultNow(),
    /** 新しいものに替えた時刻。このあとに、また使われたら、盗まれたとみなす。 */
    replacedAt: time(),
  },
  (table) => [
    index('refresh_tokens_connection_idx').on(table.connectionId),
    index('refresh_tokens_replaced_at_idx').on(table.replacedAt),
  ],
);
