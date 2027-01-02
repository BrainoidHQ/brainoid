import { NAMELESS, type ProfileUpdate } from '@brainoid/account-contract';
import type { Me } from '@brainoid/shared-contract';
import type { Queryable } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import { and, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import type { Administration, SignupEnv } from '../env.ts';
import { isPaused, pausedError } from '../guard/pauses.ts';
import { type Identity, unfreezeAccount } from '../index.ts';
import { takeWritingBack } from '../limits/writing.ts';
import { users } from './schema.ts';
import {
  mustAgree,
  recordAgreement,
  requireAgreement,
  type TermsPolicy,
  termsOf,
} from './terms.ts';
import { ensureUsername } from './usernames.ts';

export type User = typeof users.$inferSelect;

/** このサービスを運営する人か。確かめられたメールアドレスだけで決める。 */
export const isAdmin = ({ email }: Pick<Identity, 'email'>, { ADMIN_EMAILS }: Administration) =>
  email !== null && ADMIN_EMAILS.includes(email);

export async function toMe(db: Queryable, user: User, policy: TermsPolicy): Promise<Me> {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    photoUrl: user.photoUrl,
    username: await ensureUsername(db, user.id),
    mustAgree: await mustAgree(db, policy, user.id),
  };
}

export async function findUser(
  db: Queryable,
  { uid }: Pick<Identity, 'uid'>,
): Promise<User | undefined> {
  const read = async () => (await db.select().from(users).where(eq(users.authUid, uid)))[0];
  let user = await read();
  if (user?.disabledUntil && user.disabledUntil <= new Date()) {
    await endSuspensions(db, user.id);
    user = await read();
  }
  if (user) refuseSuspended(user);
  return user;
}

/** 自動で止めた人のうち、時間の過ぎた人を元に戻す。本人が来たときに、その人だけ。来ない人は、1日1回の掃除で。 */
export async function endSuspensions(db: Queryable, userId?: string): Promise<void> {
  await db.transaction(async (tx) => {
    const ended = await tx
      .update(users)
      .set(NOT_DISABLED)
      .where(and(lte(users.disabledUntil, sql`now()`), userId ? eq(users.id, userId) : undefined))
      .returning({ id: users.id });
    for (const { id } of ended) await unfreezeAccount(tx, id);
  });
}

export const NOT_DISABLED = { disabledAt: null, disabledReason: null, disabledUntil: null };

/** 管理画面を使う人の、利用者としての行。メールアドレスは、管理画面の入口で確かめてある（admin/api/src/iap.ts）。 */
export async function findOperator(db: Queryable, email: string): Promise<User> {
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.email, email))
    .orderBy(desc(users.createdAt))
    .limit(1);
  if (!user) {
    throw new AppError('forbidden', `先に、${email}でBrainoid Notesに登録してください`);
  }
  refuseSuspended(user);
  return user;
}

function refuseSuspended({ disabledAt, disabledReason, disabledUntil }: User): void {
  if (!disabledAt) return;
  const reason = disabledReason ? `。\n理由：${disabledReason}` : '';
  const what = disabledUntil
    ? 'このアカウントの利用を、一時的に自動で停止しています'
    : 'このアカウントの利用は、運営者が停止しています';
  throw new AppError('account_disabled', what + reason);
}

/**
 * 利用者の行を押さえて、いまも使える人かを確かめ直す。呼ばれてから待っている間に、
 * 利用を止められることも、ほかの端末で退会することもある。押さえている間は、どちらも起きない。
 */
export async function holdUser(
  tx: Queryable,
  userId: string,
  strength: 'update' | 'no key update',
): Promise<User> {
  const [user] = await tx.select().from(users).where(eq(users.id, userId)).for(strength);
  if (!user) throw new AppError('stale_sign_in', 'もう一度ログインしてください');
  refuseSuspended(user);
  return user;
}

const FRESH_SIGN_IN_MS = 5 * 60 * 1000;

/** 本人が、いまログインし直したばかりかを確かめる。取り返しのつかない操作と、登録の前に呼ぶ。 */
export function requireFreshSignIn({ signedInAt }: Identity): void {
  if (Date.now() - signedInAt.getTime() < FRESH_SIGN_IN_MS) return;
  throw new AppError('stale_sign_in', 'もう一度ログインしてください');
}

/**
 * 招待かクーポンを受けたか、許可リストにあることを確かめたあとに呼ぶこと。
 * 名前と写真は、最初だけログインの情報から写す。そのあとは本人が決める（updateProfile）ので、上書きしない。
 */
export const registerUser = (db: Queryable, identity: Identity): Promise<User> =>
  db.transaction((tx) => register(tx, identity));

async function register(
  tx: Queryable,
  { uid: authUid, email, displayName, photoUrl }: Identity,
): Promise<User> {
  if (await isPaused(tx, 'signup')) {
    const known = await tx.$count(users, eq(users.authUid, authUid));
    if (!known) throw pausedError('signup');
  }
  const [user] = await tx
    .insert(users)
    .values({ authUid, email, displayName, photoUrl })
    // 2つのタブから同時に来ても、登録は1つにまとまる。
    .onConflictDoUpdate({
      target: users.authUid,
      set: {
        email,
        displayName: sql`case when ${users.displayName} = ${NAMELESS} then excluded.display_name else ${users.displayName} end`,
      },
    })
    .returning();
  if (!user) throw new Error('利用者を登録できませんでした');
  await takeWritingBack(tx, user);
  await ensureUsername(tx, user.id);
  return user;
}

export async function updateProfile(
  db: Queryable,
  identity: Identity,
  userId: string,
  { displayName, usesPhoto }: ProfileUpdate,
): Promise<User> {
  const [user] = await db
    .update(users)
    .set({ displayName, photoUrl: usesPhoto ? identity.photoUrl : null })
    .where(eq(users.id, userId))
    .returning();
  // 同時に、ほかの端末で退会した。
  if (!user) throw new AppError('stale_sign_in', 'もう一度ログインしてください');
  return user;
}

/** ログイン直後に呼ぶ。登録済みなら、確かめられたメールアドレスの変更を取り込む。 */
export async function openSession(
  db: Queryable,
  identity: Identity,
  policy: SignupEnv,
  /** いま画面で同意した、規約の版。 */
  agreed?: string,
  /** 許可リストにない人が、招待もクーポンもなしで登録する前に呼ぶ。 */
  beforeJoin: () => void = () => {},
): Promise<User> {
  const user = await findUser(db, identity);
  const isAllowed = identity.email !== null && policy.ALLOWED_EMAILS.includes(identity.email);
  const isKnown = user || isAllowed || isAdmin(identity, policy);
  if (!isKnown && policy.SIGNUP_MODE !== 'open') {
    throw new AppError(
      'invite_required',
      '現在は、招待された方だけが利用できます。招待かクーポンのリンクを開いてください',
    );
  }
  // 退会した人のほかの端末は、まだログインしたまま。開いただけで、また登録してしまわないようにする。
  // 規約に同意したばかりなら、開いただけではない。読んでいる間に時間がたっても、そのまま登録する。
  const hasJustAgreed = agreed !== undefined && agreed === termsOf(policy).current?.version;
  if (!user && !hasJustAgreed) requireFreshSignIn(identity);
  // もう使っている人には、開いてから尋ねる（Me.mustAgree）。同意しなくても、書き出しと退会はできるように。
  if (!user || agreed) requireAgreement(policy, agreed);
  if (!isKnown) beforeJoin();
  // GitHubの名前は、登録の直後にわかることがある（画面のauth.tsx）。
  const isNamed = user?.displayName === NAMELESS && identity.displayName !== NAMELESS;
  const changed = !user || user.email !== identity.email || isNamed;
  const current = !changed ? user : await registerUser(db, identity);
  await recordAgreement(db, policy, current.id, agreed);
  return current;
}

/** 名前だけを、まとめて読む。退会した人の分はない。 */
export async function displayNamesOf(
  db: Queryable,
  userIds: readonly string[],
): Promise<Map<string, string>> {
  const rows = userIds.length
    ? await db
        .select({ id: users.id, displayName: users.displayName })
        .from(users)
        .where(inArray(users.id, [...userIds]))
    : [];
  return new Map(rows.map(({ id, displayName }) => [id, displayName]));
}
