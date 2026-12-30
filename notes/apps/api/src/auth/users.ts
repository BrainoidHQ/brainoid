import type { Me } from '@brainoid/contract';
import { eq } from 'drizzle-orm';
import type { Queryable } from '../db/client.ts';
import { users } from '../db/schema.ts';
import type { ServerEnv } from '../env.ts';
import { AppError } from '../http/errors.ts';
import {
  mustAgree,
  recordAgreement,
  requireAgreement,
  type TermsPolicy,
  termsOf,
} from './terms.ts';
import { ensureUsername } from './usernames.ts';
import type { Identity } from './verify.ts';

export type User = typeof users.$inferSelect;

export type Administration = Pick<ServerEnv, 'ADMIN_EMAILS'>;

/** このサービスを運営する人か。確かめられたメールアドレスだけで決める。 */
export const isAdmin = ({ email }: Pick<Identity, 'email'>, { ADMIN_EMAILS }: Administration) =>
  email !== null && ADMIN_EMAILS.includes(email);

export async function toMe(
  db: Queryable,
  user: User,
  policy: Administration & TermsPolicy,
): Promise<Me> {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    photoUrl: user.photoUrl,
    username: await ensureUsername(db, user.id),
    isAdmin: isAdmin(user, policy),
    mustAgree: await mustAgree(db, policy, user.id),
  };
}

export async function findUser(db: Queryable, identity: Identity): Promise<User | undefined> {
  const [user] = await db.select().from(users).where(eq(users.authUid, identity.uid));
  if (user?.disabledAt) {
    const reason = user.disabledReason ? `。\n理由：${user.disabledReason}` : '';
    throw new AppError('account_disabled', `このアカウントの利用は、運営者が止めています${reason}`);
  }
  return user;
}

const FRESH_SIGN_IN_MS = 5 * 60 * 1000;

/** 本人が、いまログインし直したばかりかを確かめる。取り返しのつかない操作と、登録の前に呼ぶ。 */
export function requireFreshSignIn({ signedInAt }: Identity): void {
  if (Date.now() - signedInAt.getTime() < FRESH_SIGN_IN_MS) return;
  throw new AppError('stale_sign_in', 'もう一度ログインしてください');
}

/** 招待かクーポンを受けたか、許可リストにあることを確かめたあとに呼ぶこと。 */
export async function registerUser(db: Queryable, identity: Identity): Promise<User> {
  const profile = {
    email: identity.email,
    displayName: identity.displayName,
    photoUrl: identity.photoUrl,
  };
  const [user] = await db
    .insert(users)
    .values({ authUid: identity.uid, ...profile })
    // 2つのタブから同時に来ても、登録は1つにまとまる。
    .onConflictDoUpdate({ target: users.authUid, set: profile })
    .returning();
  if (!user) throw new Error('利用者を登録できませんでした');
  await ensureUsername(db, user.id);
  return user;
}

export type SignupPolicy = Pick<ServerEnv, 'SIGNUP_MODE' | 'ALLOWED_EMAILS'> &
  Administration &
  TermsPolicy;

/** ログイン直後に呼ぶ。登録済みなら、ログインに使ったサービスでの、名前や写真の変更を取り込む。 */
export async function openSession(
  db: Queryable,
  identity: Identity,
  policy: SignupPolicy,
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
      'いまは招待された人だけが使えます。招待かクーポンのリンクを開いてください',
    );
  }
  // 退会した人のほかの端末は、まだログインしたまま。開いただけで、また登録してしまわないようにする。
  // 規約に同意したばかりなら、開いただけではない。読んでいる間に時間がたっても、そのまま登録する。
  const hasJustAgreed = agreed !== undefined && agreed === termsOf(policy).current?.version;
  if (!user && !hasJustAgreed) requireFreshSignIn(identity);
  // もう使っている人には、開いてから尋ねる（Me.mustAgree）。同意しなくても、書き出しと退会はできるように。
  if (!user || agreed) requireAgreement(policy, agreed);
  if (!isKnown) beforeJoin();
  const changed =
    !user ||
    user.email !== identity.email ||
    user.displayName !== identity.displayName ||
    user.photoUrl !== identity.photoUrl;
  const current = !changed ? user : await registerUser(db, identity);
  await recordAgreement(db, policy, current.id, agreed);
  return current;
}
