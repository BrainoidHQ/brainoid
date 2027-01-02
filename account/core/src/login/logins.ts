import { createHash } from 'node:crypto';
import type { Person, Product, Service } from '@brainoid/shared-contract';
import { and, type Column, desc, eq, gt, inArray, lt, ne, not, or, type SQL } from 'drizzle-orm';
import type { Queryable } from '../database.ts';
import { createToken, hashToken } from '../tokens.ts';
import { logins, passes, sessions } from './schema.ts';

/**
 * Brainoidのログイン。ブラウザ1つにつき1つあり、どの製品のログインも、ここにつながる。
 *
 * ブラウザに渡すのは、中身のない、推測できない文字だけ。使うたびにここを見るので、
 * ログアウト、退会、利用の停止は、どの製品でも、次の操作から効く。
 * つないだままの画面は、切れたログインの番号を返すので、呼んだ側が切る。
 */

/** サービスが確かめた、本人の情報。 */
export interface Identity extends Person {
  /** 最後にログインの操作をした時刻。使い続けても、変わらない。 */
  signedInAt: Date;
}

export interface Login extends Identity {
  loginId: string;
}

/** 引換券で引き換えられるもの。製品のログインか、同期サーバーへの接続。 */
export type Purpose = Service | 'sync';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** 使わないまま、これだけたつと切れる。 */
const IDLE_DAYS = 90;
/** 使い続けていても、これだけたつと、一度ログインし直してもらう。 */
export const LOGIN_DAYS = 365;
const PASS_MS = MINUTE;
/** 登録しないまま離れた人の、メールアドレスなどを残しておく時間。 */
const STRANGER_DAYS = 1;

const ago = (ms: number, now = Date.now()) => new Date(now - ms);
const isAlive = () =>
  and(gt(logins.seenAt, ago(IDLE_DAYS * DAY)), gt(logins.createdAt, ago(LOGIN_DAYS * DAY)));

const toLogin = ({ id, uid, provider, ...row }: typeof logins.$inferSelect): Login => ({
  loginId: id,
  uid,
  provider,
  email: row.email,
  displayName: row.displayName,
  photoUrl: row.photoUrl,
  signedInAt: row.signedInAt,
});

/** ほかの端末のログインが古いメールアドレスを持っていると、使うたびに、前のものへ戻ってしまう。 */
const shareFacts = (tx: Queryable, { uid, email, displayName, photoUrl }: Identity) =>
  tx.update(logins).set({ email, displayName, photoUrl }).where(eq(logins.uid, uid));

/** ログインを始める。返した文字を、Accountのcookieに入れる。 */
export async function openLogin(
  db: Queryable,
  identity: Identity,
  device: string,
): Promise<{ token: string; loginId: string }> {
  return db.transaction(async (tx) => {
    const { uid, provider, email, displayName, photoUrl, signedInAt } = identity;
    await shareFacts(tx, identity);
    const [login] = await tx
      .insert(logins)
      .values({ uid, provider, email, displayName, photoUrl, signedInAt, device })
      .returning({ loginId: logins.id });
    if (!login) throw new Error('ログインを開始できませんでした');
    return { ...login, token: await startSession(tx, login.loginId, 'account') };
  });
}

/** 同じ人が、同じブラウザでログインし直した。つないだサービスが変わったときも、ここで取り込む。 */
export async function renewLogin(
  db: Queryable,
  loginId: string,
  identity: Identity,
): Promise<void> {
  await db.transaction(async (tx) => {
    const { uid, provider, signedInAt } = identity;
    await shareFacts(tx, identity);
    await tx
      .update(logins)
      .set({ provider, signedInAt })
      .where(and(eq(logins.id, loginId), eq(logins.uid, uid)));
  });
}

/** 製品のログインを始める。返した文字を、その製品のアドレスのcookieに入れる。 */
export async function startSession(
  db: Queryable,
  loginId: string,
  product: Product,
): Promise<string> {
  const token = createToken();
  await db.insert(sessions).values({ tokenHash: hashToken(token), loginId, product });
  return token;
}

/** その製品で使えるログイン。切れているか、ほかの製品のものなら、null。 */
export async function findLogin(
  db: Queryable,
  product: Product,
  token: string,
): Promise<Login | null> {
  const [row] = await db
    .select({ login: logins })
    .from(sessions)
    .innerJoin(logins, eq(logins.id, sessions.loginId))
    .where(and(eq(sessions.tokenHash, hashToken(token)), eq(sessions.product, product), isAlive()));
  if (!row) return null;
  if (row.login.seenAt < ago(HOUR)) {
    await db.update(logins).set({ seenAt: new Date() }).where(eq(logins.id, row.login.id));
  }
  return toLogin(row.login);
}

/** 引換券を出す。`challenge` を付けると、元の文字を知っているブラウザでしか使えない。 */
export async function issuePass(
  db: Queryable,
  loginId: string,
  purpose: Purpose,
  challenge: string | null = null,
): Promise<string> {
  const token = createToken();
  const expiresAt = new Date(Date.now() + PASS_MS);
  await db
    .insert(passes)
    .values({ tokenHash: hashToken(token), loginId, purpose, challenge, expiresAt });
  return token;
}

export const challengeOf = (verifier: string) =>
  createHash('sha256').update(verifier).digest('base64url');

/** 引換券を使う。だめな使い方をしても消えるので、試し続けることはできない。 */
export async function usePass(
  db: Queryable,
  purpose: Purpose,
  token: string,
  verifier: string | null = null,
): Promise<Login | null> {
  const [pass] = await db
    .delete(passes)
    .where(eq(passes.tokenHash, hashToken(token)))
    .returning();
  if (!pass || pass.purpose !== purpose || pass.expiresAt <= new Date()) return null;
  if (pass.challenge !== (verifier && challengeOf(verifier))) return null;
  const [login] = await db
    .select()
    .from(logins)
    .where(and(eq(logins.id, pass.loginId), isAlive()));
  return login ? toLogin(login) : null;
}

/** いまもつながっていてよいログインだけを残す。切れたという知らせを、聞き逃したかもしれないときに使う。 */
export async function findAlive(db: Queryable, loginIds: string[]): Promise<Set<string>> {
  const rows = await db
    .select({ id: logins.id })
    .from(logins)
    .where(and(inArray(logins.id, loginIds), isAlive()));
  return new Set(rows.map(({ id }) => id));
}

/** この人がログインしている端末。最近使ったものから並べる。 */
export const listLogins = (db: Queryable, uid: string) =>
  db
    .select({
      id: logins.id,
      device: logins.device,
      createdAt: logins.createdAt,
      seenAt: logins.seenAt,
    })
    .from(logins)
    .where(and(eq(logins.uid, uid), isAlive()))
    .orderBy(desc(logins.seenAt), desc(logins.id));

/** 切ったログインの番号を返す。どの製品のログインも、一緒に消える。 */
async function end(db: Queryable, which: SQL | undefined): Promise<string[]> {
  const ended = await db.delete(logins).where(which).returning({ id: logins.id });
  return ended.map(({ id }) => id);
}

export const endLogin = (db: Queryable, uid: string, loginId: string) =>
  end(db, and(eq(logins.id, loginId), eq(logins.uid, uid)));

/** ほかの端末のログインを、全部切る。 */
export const endOtherLogins = (db: Queryable, uid: string, loginId: string) =>
  end(db, and(ne(logins.id, loginId), eq(logins.uid, uid)));

export const endAllLogins = (db: Queryable, uid: string) => end(db, eq(logins.uid, uid));

/** 全員の、すべてのログインを切る。切れた数を返す。運営する人が、緊急のときにだけ使う。 */
export const endEveryLogin = async (db: Queryable): Promise<number> =>
  (await end(db, undefined)).length;

/**
 * 切れたログインと、登録しないまま離れた人の情報を消す。1日1回の掃除から呼ぶ。
 * 登録しているかは、Accountの表ではわからないので、呼ぶ側が条件で渡す。
 */
export async function purgeLogins(
  db: Queryable,
  now: Date,
  isRegistered: (uid: Column) => SQL,
): Promise<number> {
  const before = (days: number) => ago(days * DAY, now.getTime());
  await db.delete(passes).where(lt(passes.expiresAt, now));
  const ended = await end(
    db,
    or(
      lt(logins.seenAt, before(IDLE_DAYS)),
      lt(logins.createdAt, before(LOGIN_DAYS)),
      and(lt(logins.createdAt, before(STRANGER_DAYS)), not(isRegistered(logins.uid))),
    ),
  );
  return ended.length;
}
