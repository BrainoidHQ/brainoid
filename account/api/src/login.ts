import { createHmac } from 'node:crypto';
import {
  challengeOf,
  createToken,
  describeDevice,
  endLogin,
  endOtherLogins,
  issuePass,
  listLogins,
  openLogin,
  renewLogin,
  startSession,
  usePass,
} from '@brainoid/account';
import {
  LOGIN_FAILED,
  type LoginDevice,
  type LoginState,
  PRODUCTS,
  type Service,
  type SignInServices,
  signInTokenSchema,
} from '@brainoid/account/contract';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { cutLogins } from '../auth/signing-out.ts';
import type { VerifyToken } from '../auth/verify.ts';
import type { Database } from '../db/client.ts';
import type { ServerEnv } from '../env.ts';
import { sawSign } from '../guard/signs.ts';
import type { AppEnv } from './app.ts';
import { AppError } from './errors.ts';
import type { HttpLimits } from './limiting.ts';
import type { Places } from './places.ts';
import { readId, readJson } from './reading.ts';

/**
 * 製品をまたぐログイン。ログインの画面はAccountにだけあり、製品へは、1回だけ使える引換券で渡す。
 *
 *   製品 /api/login/start → Account /api/login/authorize →（まだなら /sign-in でログイン）
 *     → 製品 /api/login/callback → 元のページ
 *
 * 引換券は、行き先の製品と、頼んだブラウザでしか使えない。URLから盗まれても使えず、
 * ほかの人の引換券を踏まされて、その人としてログインさせられることもない。
 */
export interface LoginDependencies {
  db: Database;
  verify: VerifyToken;
  env: ServerEnv;
  places: Places;
  limited: HttpLimits;
  authenticated: MiddlewareHandler<AppEnv>;
}

/** ログインの画面で、いま操作したばかりの通行証だけを受け取る。拾った古いものから、長いログインを作らせない。 */
const JUST_SIGNED_IN_MS = 5 * 60 * 1000;
/** 戻るページのURLの長さ。長すぎると、途中でどこかのサーバーが断る。 */
const PATH_MAX = 4_000;
const STATE_MAX = PATH_MAX * 2;
const SERVICES = PRODUCTS.filter((product) => product !== 'account');

export function loginRoutes({
  db,
  verify,
  env,
  places,
  limited,
  authenticated,
}: LoginDependencies): Hono<AppEnv> {
  const { visiting } = limited;
  const routes = new Hono<AppEnv>();
  const atAccount = places.only('account');
  const atService = places.only(...SERVICES);

  /** サービスでのログインが、本当に済んだかを確かめる。 */
  async function readSignIn(c: Context<AppEnv>) {
    places.requireOwnPage(c);
    const { token } = await readJson(c, signInTokenSchema);
    try {
      return await verify(token);
    } catch (error) {
      limited.countStranger(c);
      throw error;
    }
  }

  return (
    routes
      // ---- どのアドレスにもあるもの ----
      .get('/', visiting, async (c) => {
        const login = await places.findHere(db, c);
        if (!login) return c.json({ person: null } satisfies LoginState);
        const { loginId: _, signedInAt: __, ...person } = login;
        return c.json({ person } satisfies LoginState);
      })
      .delete('/', visiting, async (c) => {
        places.requireOwnPage(c);
        const login = await places.findHere(db, c);
        if (login) await cutLogins(db, (tx) => endLogin(tx, login.uid, login.loginId));
        places.dropLogin(c);
        return c.body(null, 204);
      })

      // ---- 製品のアドレスにあるもの ----
      .get('/start', atService, visiting, async (c) => {
        const product = places.productAt(c) as Service;
        const to = places.urlOf(product, c.req.query('to'));
        if (await places.findHere(db, c)) return c.redirect(String(to), 303);
        const path = to.pathname + to.search;
        const state = [createToken(), toText(path.length > PATH_MAX ? '/' : path)].join('.');
        const door = places.readDoor(c) ?? createToken();
        places.keepDoor(c, door);
        const authorize = places.urlOf('account', '/api/login/authorize');
        authorize.search = String(
          new URLSearchParams({
            product,
            state,
            challenge: challengeOf(verifierOf(door, state)),
          }),
        );
        return c.redirect(String(authorize), 303);
      })
      .get('/callback', atService, visiting, async (c) => {
        const product = places.productAt(c) as Service;
        const { state = '', pass } = c.req.query();
        const to = places.urlOf(product, fromText(state.split('.')[1] ?? ''));
        // 頼んでいないブラウザに届いた引換券も、ここで使い終える。URLに残ったものを、あとから使わせない。
        const door = places.readDoor(c) ?? createToken();
        const login = pass && (await usePass(db, product, pass, verifierOf(door, state)));
        if (!login) {
          limited.countStranger(c);
          sawSign('forged-login');
          to.searchParams.set(LOGIN_FAILED, '');
          return c.redirect(String(to), 303);
        }
        places.keepLogin(c, await startSession(db, login.loginId, product));
        return c.redirect(String(to), 303);
      })

      // ---- Accountのアドレスにあるもの ----
      .get('/authorize', atAccount, visiting, async (c) => {
        const { product, state, challenge } = readRequest(c);
        const callback = places.urlOf(product, '/api/login/callback');
        const login = await places.findHere(db, c);
        if (login) {
          const pass = await issuePass(db, login.loginId, product, challenge);
          callback.search = String(new URLSearchParams({ pass, state }));
          return c.redirect(String(callback), 303);
        }
        const door = places.urlOf('account', '/sign-in');
        door.search = String(new URLSearchParams({ product, state, challenge }));
        return c.redirect(String(door), 303);
      })
      .get('/services', atAccount, visiting, (c) =>
        c.json({
          apiKey: env.AUTH_API_KEY,
          authDomain: env.AUTH_DOMAIN,
          projectId: env.AUTH_PROJECT_ID,
          providers: env.SIGN_IN_PROVIDERS,
          emulatorUrl: env.AUTH_EMULATOR_URL ?? null,
        } satisfies SignInServices),
      )
      .post('/', atAccount, visiting, async (c) => {
        const identity = await readSignIn(c);
        if (Date.now() - identity.signedInAt.getTime() > JUST_SIGNED_IN_MS) {
          throw new AppError('stale_sign_in', 'もう一度ログインしてください');
        }
        const before = await places.findHere(db, c);
        const device = describeDevice(c.req.header('User-Agent'));
        const { token } = await openLogin(db, identity, device);
        // 同じブラウザの前のログインは、もう使わない。
        if (before) await cutLogins(db, (tx) => endLogin(tx, before.uid, before.loginId));
        places.keepLogin(c, token);
        return c.body(null, 204);
      })
      .post('/again', atAccount, authenticated, async (c) => {
        const identity = await readSignIn(c);
        const { uid, loginId } = c.get('identity');
        if (identity.uid !== uid) {
          throw new AppError(
            'forbidden',
            '別のアカウントが選ばれました。現在ログイン中のアカウントを選択してください',
          );
        }
        await renewLogin(db, loginId, identity);
        return c.body(null, 204);
      })
      .get('/devices', atAccount, authenticated, async (c) => {
        const { uid, loginId } = c.get('identity');
        const devices = (await listLogins(db, uid)).map(
          ({ id, device, createdAt, seenAt }): LoginDevice => ({
            id,
            name: device,
            signedInAt: createdAt.toISOString(),
            seenAt: seenAt.toISOString(),
            isCurrent: id === loginId,
          }),
        );
        // いま使っている端末を先に出す。
        return c.json(devices.sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent)));
      })
      .delete('/devices', atAccount, authenticated, async (c) => {
        const { uid, loginId } = c.get('identity');
        await cutLogins(db, (tx) => endOtherLogins(tx, uid, loginId));
        return c.body(null, 204);
      })
      .delete('/devices/:loginId', atAccount, authenticated, async (c) => {
        const target = readId(c.req.param('loginId'));
        await cutLogins(db, (tx) => endLogin(tx, c.get('identity').uid, target));
        return c.body(null, 204);
      })
  );
}

const toText = (path: string) => Buffer.from(path).toString('base64url');
const fromText = (text: string) => Buffer.from(text, 'base64url').toString();

/** 引換券を使うときに要る文字。頼んだブラウザのcookieからしか作れない。 */
const verifierOf = (door: string, state: string) =>
  createHmac('sha256', door).update(state).digest('base64url');

/** 製品からの頼みを読む。戻り先は、決まったアドレスだけ。URLで渡された場所へは、絶対に送らない。 */
function readRequest(c: Context) {
  const { product: name, state = '', challenge = '' } = c.req.query();
  const product = SERVICES.find((one) => one === name);
  const isSound =
    /^[\w-]+\.[\w-]*$/.test(state) && state.length <= STATE_MAX && /^[\w-]{43}$/.test(challenge);
  if (!product || !isSound) {
    throw new AppError('bad_request', 'ログインを開始できません。元の画面からやり直してください');
  }
  return { product, state, challenge };
}
