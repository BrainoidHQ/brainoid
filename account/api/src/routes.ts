import {
  acceptInviteSchema,
  accountNoticeSchema,
  agreeSchema,
  autoLimitSchema,
  inviteTokenSchema,
  updateAccountSchema,
  updateProfileSchema,
} from '@brainoid/account-contract';
import type {
  AddressEnv,
  AppEnv,
  BalanceEnv,
  Entrance,
  PaymentEnv,
  SignInEnv,
  SignupEnv,
} from '@brainoid/account-core';
import {
  applyCoupon,
  changeUsername,
  connectCard,
  createClientFinder,
  dismissNotice,
  ensureAccount,
  type FindClient,
  getAiAccount,
  isAdmin,
  listOwnUses,
  noticeOf,
  openSession,
  readUseCursor,
  setAutoLimit,
  showCoupon,
  toMe,
  updateProfile,
} from '@brainoid/account-core';
import { placesOfUses } from '@brainoid/notes-core';
import type { PlusOffer } from '@brainoid/shared-contract';
import type { Allowed, Database } from '@brainoid/shared-server';
import { AppError, readJson, sawUnreadable } from '@brainoid/shared-server';
import { Hono } from 'hono';
import { connectionRoutes } from './connections.ts';
import { loginRoutes } from './login.ts';
import { oauthRoutes } from './oauth.ts';
import { paymentRoutes, plusRoutes } from './payments.ts';
import type { VerifyToken } from './verify.ts';
import { previewWithdrawal, withdraw } from './withdrawal.ts';

/** 残高と知らせは、どの製品の画面でも見せ、自動で動くAIの上限もその場で変えられる。 */
const EVERYWHERE = /^\/api\/account\/(balance|notice)(\/|$)/;

export interface AccountDependencies extends Entrance {
  db: Database;
  env: AddressEnv & SignInEnv & SignupEnv & BalanceEnv & PaymentEnv;
  /** 会費のBrainoid Plusで、増えるもの。どの製品が動いているかで変わるので、組み立てる側が渡す。 */
  plus: PlusOffer | null;
  verify: VerifyToken;
  /** つなごうとしている外部のアプリを確かめる。試験で差し替える。 */
  findClient?: FindClient;
}

/** ログイン、利用者、残高、支払い、外部のアプリとの連携。 */
export function accountRoutes({
  db,
  env,
  plus,
  verify,
  findClient = createClientFinder(undefined, sawUnreadable),
  places,
  limited,
  authenticated,
  members,
  unlessPaused,
}: AccountDependencies): Hono<AppEnv> {
  const { visiting } = limited;
  const atAccount = places.only('account');
  const routes = new Hono<AppEnv>();
  routes.use('/account/*', (c, next) =>
    EVERYWHERE.test(c.req.path) ? next() : atAccount(c, next),
  );
  routes.route('/login', loginRoutes({ db, verify, env, places, limited, authenticated }));
  // 外部のアプリとの連携。許可を出す手続きと、本人があとから見直すところ。
  routes.route('/oauth', oauthRoutes({ db, places, limited }));
  routes.route(
    '/account/connections',
    connectionRoutes({ db, places, limited, findClient, members, unlessPaused }),
  );

  routes.post('/session', authenticated, async (c) => {
    const join = () => limited.countSignup(c);
    const user = await openSession(db, c.get('identity'), env, undefined, join);
    return c.json(await toMe(db, user, env));
  });
  // 規約に同意して、使い始めるか、使い続ける。
  routes.post('/session/agree', authenticated, async (c) => {
    const { version } = await readJson(c, agreeSchema);
    const join = () => limited.countSignup(c);
    const user = await openSession(db, c.get('identity'), env, version, join);
    return c.json(await toMe(db, user, env));
  });

  // AIの残高。どの製品で使った分も、ここでまとめて見せる。
  const balance = new Hono<AppEnv>()
    .use(...members)
    .get('/', async (c) => c.json(await getAiAccount(db, env, c.get('user').id)))
    .get('/uses', async (c) =>
      c.json(
        await listOwnUses(db, c.get('user').id, readUseCursor(c.req.query('after')), placesOfUses),
      ),
    )
    .put('/auto-limit', limited.changing(10), async (c) => {
      const { yen } = await readJson(c, autoLimitSchema);
      await ensureAccount(db, env, c.get('user').id);
      await setAutoLimit(db, c.get('user').id, yen);
      return c.json(await getAiAccount(db, env, c.get('user').id));
    });
  routes.route('/account/balance', balance);

  routes.get('/account/notice', ...members, async (c) =>
    c.json({ notice: await noticeOf(db, c.get('user').id) }),
  );
  routes.delete('/account/notice/:notice', ...members, async (c) => {
    const notice = accountNoticeSchema.safeParse(c.req.param('notice'));
    if (!notice.success) throw new AppError('not_found', 'このお知らせはありません');
    await dismissNotice(db, c.get('user').id, notice.data);
    return c.body(null, 204);
  });
  const card = connectCard(env, plus);
  const paying = { db, env, card, limited, members, unlessPaused };
  routes.route('/account/plus', plusRoutes(paying));
  routes.route('/account/payments', paymentRoutes(paying));

  // クーポンのコードも、招待と同じ理由で、本文で受け取る。
  routes.post('/account/coupons/preview', visiting, limited.guessing, async (c) => {
    const { token } = await readJson(c, inviteTokenSchema);
    return c.json(await showCoupon(db, token));
  });
  routes.post('/account/coupons/apply', authenticated, limited.guessing, async (c) => {
    const { token, agreedTerms } = await readJson(c, acceptInviteSchema);
    return c.json(await applyCoupon(db, env, card, c.get('identity'), token, agreedTerms));
  });

  // 前の名前は、ほかの人が使えないように残り続ける。
  routes.patch('/account', ...members, limited.changing(10), async (c) => {
    const { username } = await readJson(c, updateAccountSchema);
    await changeUsername(db, c.get('user').id, username, {
      isAdmin: isAdmin(c.get('identity'), env),
    });
    return c.json(await toMe(db, c.get('user'), env));
  });
  routes.put('/account/profile', ...members, limited.changing(10), async (c) => {
    const profile = await readJson(c, updateProfileSchema);
    const user = await updateProfile(db, c.get('identity'), c.get('user').id, profile);
    return c.json(await toMe(db, user, env));
  });
  routes.get('/account/withdrawal', ...members, async (c) =>
    c.json(await previewWithdrawal(db, c.get('user').id)),
  );
  routes.delete('/account', ...members, async (c) => {
    await withdraw(db, card, c.get('identity'), c.get('user').id);
    places.dropLogin(c);
    return c.body(null, 204);
  });

  return routes;
}

/** ログインのサービスは、Accountの画面だけが使う。 */
export function allowedAtAccount(env: SignInEnv): Allowed {
  const local = env.AUTH_EMULATOR_URL ? [env.AUTH_EMULATOR_URL] : [];
  return {
    scripts: ['https://apis.google.com'],
    connections: [
      'https://identitytoolkit.googleapis.com',
      'https://securetoken.googleapis.com',
      ...local,
    ],
    frames: [`https://${env.AUTH_DOMAIN}`, ...local],
    talksToPopups: true,
  };
}
