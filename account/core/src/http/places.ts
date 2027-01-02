import { findLogin, LOGIN_DAYS, type Login } from '@brainoid/account';
import { PERSON_HEADER, PRODUCTS, type Product } from '@brainoid/account/contract';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import type { Queryable } from '../db/client.ts';
import { type ServerEnv, urlsOf } from '../env.ts';
import { AppError, Suspicious } from './errors.ts';

/**
 * 製品ごとのアドレスと、そこで使うcookie。1つのサーバーが、アドレスを見て、どの製品として答えるかを決める。
 *
 * cookieは、そのアドレスにだけ送られる。Notesの画面に弱いところがあっても、Accountのログインは使えない。
 * ただ、同じ brainoid.dev の下にあるアドレスは、ブラウザから見ると同じサイトなので、SameSiteだけでは守れない。
 * どの画面から来たかも、毎回ここで確かめる。
 */

const LOGIN_COOKIE = 'brainoid-login';
/** ログインを頼んだブラウザだけが持つ、推測できない文字（http/login.ts）。 */
const DOOR_COOKIE = 'brainoid-door';
const DAY_SECONDS = 24 * 60 * 60;

export type Places = ReturnType<typeof createPlaces>;

/** このアドレスの画面から呼ばれたか。ほかのサイトの画面や、ほかの製品の画面なら、ブラウザがそう書いてくる。 */
export function isOwnPage(c: Context, home: URL): boolean {
  const origin = c.req.header('Origin');
  const site = c.req.header('Sec-Fetch-Site');
  return (!origin || origin === home.origin) && (!site || site === 'same-origin');
}

export function createPlaces(
  env: Pick<ServerEnv, 'APP_URL' | 'ACCOUNT_URL' | 'DRIVE_URL' | 'SIGN_IN_PROVIDERS'>,
) {
  const addresses = urlsOf(env);
  const urls = Object.fromEntries(
    PRODUCTS.map((product) => [product, new URL(addresses[product])]),
  ) as Record<Product, URL>;
  const products = new Map(PRODUCTS.map((product) => [urls[product].host, product]));
  // 手元の開発ではhttpなので、httpsでしか使えない印は付けられない。本番では、必ずhttps（env.ts）。
  const isSecure = Object.values(urls).every(({ protocol }) => protocol === 'https:');
  const prefix = isSecure ? ({ prefix: 'host' } as const) : {};
  const read = (c: Context, name: string) =>
    isSecure ? getCookie(c, name, 'host') : getCookie(c, name);
  const write = (c: Context, name: string, value: string, maxAge: number) =>
    setCookie(c, name, value, {
      ...prefix,
      path: '/',
      secure: isSecure,
      httpOnly: true,
      sameSite: 'Lax',
      maxAge,
    });

  /** どの製品のアドレスに来たか。どれでもなければundefined。 */
  const productAt = (c: Context) => products.get(new URL(c.req.url).host);

  /** そのアドレスの画面から呼ばれたかを確かめる。ほかのサイトも、ほかの製品の画面も断る。 */
  function requireOwnPage(c: Context): void {
    const product = productAt(c);
    if (product && isOwnPage(c, urls[product])) return;
    throw new Suspicious('foreign-page', 'forbidden', 'この画面からこの操作はできません');
  }

  async function findHere(db: Queryable, c: Context): Promise<Login | null> {
    const product = productAt(c);
    const token = read(c, LOGIN_COOKIE);
    const login = product && token ? await findLogin(db, product, token) : null;
    if (login && !env.SIGN_IN_PROVIDERS.includes(login.provider)) return null;
    return login;
  }

  return {
    productAt,
    /** その製品のアドレスでだけ答える。ほかのアドレスでは、あるとも言わない。 */
    only:
      (...here: Product[]): MiddlewareHandler =>
      async (c, next) => {
        const product = productAt(c);
        if (!product || !here.includes(product)) {
          throw new AppError('not_found', 'このAPIはありません');
        }
        await next();
      },
    requireOwnPage,
    /** その製品のページのURL。pathに何を渡しても、ほかのサイトへは出ない。 */
    urlOf(product: Product, path = '/'): URL {
      const url = URL.parse(path, urls[product]);
      return url?.origin === urls[product].origin ? url : new URL(urls[product]);
    },
    /** いまのログイン。していなければnull。 */
    findHere,
    /** ログインしている人を確かめる。画面が別の人のものなら断る。 */
    async identify(db: Queryable, c: Context): Promise<Login> {
      requireOwnPage(c);
      const login = await findHere(db, c);
      if (!login) throw new AppError('unauthenticated', 'ログインしてください');
      // ほかのタブで別の人に入れ替わっていたら、前の人の画面が頼んだことを、次の人の名前でしない。
      if (c.req.header(PERSON_HEADER) !== login.uid) {
        throw new AppError(
          'unauthenticated',
          'この画面を開いたあとに、ログイン中のアカウントが変わりました。画面を再読み込みしてください',
        );
      }
      return login;
    },
    keepLogin: (c: Context, token: string) =>
      write(c, LOGIN_COOKIE, token, LOGIN_DAYS * DAY_SECONDS),
    dropLogin: (c: Context) => write(c, LOGIN_COOKIE, '', 0),
    readDoor: (c: Context) => read(c, DOOR_COOKIE),
    keepDoor: (c: Context, secret: string) => write(c, DOOR_COOKIE, secret, DAY_SECONDS),
  };
}
