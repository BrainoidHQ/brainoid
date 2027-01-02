import type { Service } from '@brainoid/shared-contract';
import { and, desc, eq, gt, inArray, isNull, lt, or, type SQL } from 'drizzle-orm';
import type { Queryable } from '../database.ts';
import { challengeOf } from '../login/logins.ts';
import { createToken, hashToken } from '../tokens.ts';
import { accessTokens, connectionCodes, connections, refreshTokens } from './schema.ts';

/**
 * 本人が許可した、外部のアプリとの連携。決まりはOAuth 2.1に合わせてある。
 *
 * アプリに渡すのは、中身のない、推測できない文字だけ。使うたびにここを見るので、
 * 本人が切れば、次に呼ばれたときから効く。ログインとは別のもので、ログアウトしても、つながりは残る。
 */
export interface OpenConnection {
  id: string;
  /** だれのつながりか。利用を止められていないかは、呼ぶ側が確かめる。 */
  uid: string;
  name: string;
  host: string | null;
  createdAt: Date;
  seenAt: Date;
}

/** アプリに渡す文字。 */
export interface Tokens {
  accessToken: string;
  /** accessTokenが使える時間（秒）。 */
  expiresIn: number;
  refreshToken: string;
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** 使わないまま、これだけたつと切れる。 */
const IDLE_DAYS = 90;
/** 使い続けていても、これだけたつと、一度許可し直してもらう。 */
const CONNECTION_DAYS = 365;
const CODE_MS = MINUTE;
const ACCESS_MS = HOUR;
/** 新しい文字を受け取り損ねたアプリが、前の文字でやり直せる時間。 */
const REPLACED_MS = 2 * MINUTE;
/** アプリが受け取りに来なかったものと、期限の過ぎたものを、残しておく時間。 */
const LEFTOVER_DAYS = 1;

const ago = (ms: number, now = Date.now()) => new Date(now - ms);
const later = (ms: number) => new Date(Date.now() + ms);
const isAlive = () =>
  and(
    gt(connections.seenAt, ago(IDLE_DAYS * DAY)),
    gt(connections.createdAt, ago(CONNECTION_DAYS * DAY)),
  );

type Row = typeof connections.$inferSelect;
const toOpen = ({ id, uid, name, host, createdAt, seenAt }: Row): OpenConnection => ({
  id,
  uid,
  name,
  host,
  createdAt,
  seenAt: seenAt ?? createdAt,
});

/** 許可されたアプリ。codeは、戻る場所のURLに付けて渡す引換券。 */
export async function allowApp(
  db: Queryable,
  app: {
    uid: string;
    product: Service;
    clientId: string;
    name: string;
    host: string | null;
    redirectUri: string;
    challenge: string;
  },
): Promise<{ id: string; code: string }> {
  return db.transaction(async (tx) => {
    const { redirectUri, challenge, ...facts } = app;
    const [connection] = await tx
      .insert(connections)
      .values(facts)
      .returning({ id: connections.id });
    if (!connection) throw new Error('アプリと連携できませんでした');
    const code = createToken();
    await tx.insert(connectionCodes).values({
      codeHash: hashToken(code),
      connectionId: connection.id,
      redirectUri,
      challenge,
      expiresAt: later(CODE_MS),
    });
    return { ...connection, code };
  });
}

async function issueTokens(tx: Queryable, connectionId: string): Promise<Tokens> {
  const [accessToken, refreshToken] = [createToken(), createToken()];
  await tx
    .delete(accessTokens)
    .where(and(eq(accessTokens.connectionId, connectionId), lt(accessTokens.expiresAt, ago(0))));
  await tx
    .insert(accessTokens)
    .values({ tokenHash: hashToken(accessToken), connectionId, expiresAt: later(ACCESS_MS) });
  await tx.insert(refreshTokens).values({ tokenHash: hashToken(refreshToken), connectionId });
  await tx.update(connections).set({ seenAt: new Date() }).where(eq(connections.id, connectionId));
  return { accessToken, expiresIn: ACCESS_MS / 1000, refreshToken };
}

/** 引換券を、アプリに渡す文字に替える。だめな使い方をしても使い終わるので、試し続けることはできない。 */
export async function useConnectionCode(
  db: Queryable,
  asked: { code: string; clientId: string; redirectUri: string; verifier: string },
): Promise<Tokens | null> {
  return db.transaction(async (tx) => {
    const isAsked = eq(connectionCodes.codeHash, hashToken(asked.code));
    const [code] = await tx
      .update(connectionCodes)
      .set({ usedAt: new Date() })
      .where(and(isAsked, isNull(connectionCodes.usedAt)))
      .returning();
    if (!code) {
      // 2回目。どちらかは盗んだものかもしれず、見分けられないので、つながりごと切る。
      const used = tx
        .select({ id: connectionCodes.connectionId })
        .from(connectionCodes)
        .where(isAsked);
      await end(tx, inArray(connections.id, used));
      return null;
    }
    const [connection] = await tx
      .select({ clientId: connections.clientId })
      .from(connections)
      .where(eq(connections.id, code.connectionId));
    const isRight =
      code.expiresAt > new Date() &&
      connection?.clientId === asked.clientId &&
      code.redirectUri === asked.redirectUri &&
      code.challenge === challengeOf(asked.verifier);
    return isRight ? issueTokens(tx, code.connectionId) : null;
  });
}

/** 期限が切れる前に、新しい文字に替える。前の文字は、もう使えなくなる。 */
export async function renewTokens(
  db: Queryable,
  { refreshToken, clientId }: { refreshToken: string; clientId: string },
): Promise<Tokens | null> {
  return db.transaction(async (tx) => {
    const [found] = await tx
      .select({ token: refreshTokens, clientId: connections.clientId })
      .from(refreshTokens)
      .innerJoin(connections, eq(connections.id, refreshTokens.connectionId))
      .where(and(eq(refreshTokens.tokenHash, hashToken(refreshToken)), isAlive()))
      .for('update');
    if (!found || found.clientId !== clientId) return null;
    const { tokenHash, connectionId, replacedAt } = found.token;
    if (replacedAt && replacedAt < ago(REPLACED_MS)) {
      // 替えたはずの文字が、また使われた。盗まれたのかもしれないので、つながりごと切る。
      await end(tx, eq(connections.id, connectionId));
      return null;
    }
    if (!replacedAt) {
      await tx
        .update(refreshTokens)
        .set({ replacedAt: new Date() })
        .where(eq(refreshTokens.tokenHash, tokenHash));
    }
    return issueTokens(tx, connectionId);
  });
}

/** アプリが付けてきた文字から、つながりを探す。切れているか、ほかの製品のものなら、null。 */
export async function findConnection(
  db: Queryable,
  product: Service,
  accessToken: string,
): Promise<OpenConnection | null> {
  const [row] = await db
    .select({ connection: connections })
    .from(accessTokens)
    .innerJoin(connections, eq(connections.id, accessTokens.connectionId))
    .where(
      and(
        eq(accessTokens.tokenHash, hashToken(accessToken)),
        gt(accessTokens.expiresAt, ago(0)),
        eq(connections.product, product),
        isAlive(),
      ),
    );
  if (!row) return null;
  if (!row.connection.seenAt || row.connection.seenAt < ago(HOUR)) {
    await db
      .update(connections)
      .set({ seenAt: new Date() })
      .where(eq(connections.id, row.connection.id));
  }
  return toOpen(row.connection);
}

/** この人がつないでいるアプリ。最近使ったものから並べる。 */
export async function listConnections(
  db: Queryable,
  uid: string,
  product: Service,
): Promise<OpenConnection[]> {
  const rows = await db
    .select()
    .from(connections)
    .where(and(eq(connections.uid, uid), eq(connections.product, product), isAlive()))
    .orderBy(desc(connections.seenAt), desc(connections.id));
  return rows.map(toOpen);
}

/** 番号からまとめて探す。切れたものは、入らない。 */
export async function findConnections(db: Queryable, ids: string[]): Promise<OpenConnection[]> {
  if (!ids.length) return [];
  const rows = await db
    .select()
    .from(connections)
    .where(and(inArray(connections.id, ids), isAlive()));
  return rows.map(toOpen);
}

/** 切った数を返す。渡した文字も、一緒に消える。 */
async function end(db: Queryable, which: SQL | undefined): Promise<number> {
  const ended = await db.delete(connections).where(which).returning({ id: connections.id });
  return ended.length;
}

export const endConnection = (db: Queryable, uid: string, id: string) =>
  end(db, and(eq(connections.id, id), eq(connections.uid, uid)));

export const endAllConnections = (db: Queryable, uid: string) => end(db, eq(connections.uid, uid));

/** 全員の、すべての連携を解除する。運営する人が、緊急のときにだけ使う。 */
export const endEveryConnection = (db: Queryable) => end(db, undefined);

/** アプリの側から切る。渡した文字のどちらかを持っていれば切れる。 */
export async function endConnectionOf(
  db: Queryable,
  token: string,
  clientId: string,
): Promise<number> {
  const tokenHash = hashToken(token);
  const owned = (table: typeof accessTokens | typeof refreshTokens) =>
    inArray(
      connections.id,
      db.select({ id: table.connectionId }).from(table).where(eq(table.tokenHash, tokenHash)),
    );
  return end(
    db,
    and(eq(connections.clientId, clientId), or(owned(accessTokens), owned(refreshTokens))),
  );
}

/** 切れたつながりと、使い終えた文字を消す。1日1回の掃除から呼ぶ。 */
export async function purgeConnections(db: Queryable, now: Date): Promise<number> {
  const before = (days: number) => ago(days * DAY, now.getTime());
  const leftover = before(LEFTOVER_DAYS);
  await db.delete(connectionCodes).where(lt(connectionCodes.expiresAt, leftover));
  await db.delete(accessTokens).where(lt(accessTokens.expiresAt, leftover));
  // 替えたあとの文字は、盗まれて先に使われたことに、本物のアプリが戻ってきたときに気づけるように、長めに残す。
  await db.delete(refreshTokens).where(lt(refreshTokens.replacedAt, before(IDLE_DAYS)));
  return end(
    db,
    or(
      lt(connections.createdAt, before(CONNECTION_DAYS)),
      lt(connections.seenAt, before(IDLE_DAYS)),
      and(isNull(connections.seenAt), lt(connections.createdAt, leftover)),
    ),
  );
}
