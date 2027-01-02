import type { VerifyToken } from '@brainoid/account-api';
import { accountRoutes, allowedAtAccount, oauthMetadata } from '@brainoid/account-api';
import {
  type AppEnv,
  createEntrance,
  describePayments,
  type FindClient,
  hasBalance,
  LIMITS,
  type Limits,
  PaymentError,
  paymentFailed,
  plusOffer,
  policyOf,
  scaleLimits,
  termsOf,
  urlsOf,
} from '@brainoid/account-core';
import { allowedAtDrive, driveRoutes } from '@brainoid/drive-api';
import {
  LOCAL_FILES,
  type OpenedDrive,
  openDrive,
  StorageFull,
  storageFull,
} from '@brainoid/drive-core';
import { allowedAtNotes, mcpRoutes, notesRoutes } from '@brainoid/notes-api';
import { canTidy, createQueue, type Enqueue, stopWork } from '@brainoid/notes-core';
import type { PublicConfig } from '@brainoid/shared-contract';
import { PRODUCTS, type Product } from '@brainoid/shared-contract';
import type { Database } from '@brainoid/shared-server';
import {
  AppError,
  limitBody,
  MAX_BODY_BYTES,
  protectPage,
  respondWithError,
  serveWeb,
} from '@brainoid/shared-server';
import { sql } from 'drizzle-orm';
import { Hono, type MiddlewareHandler } from 'hono';
import type { ServerEnv } from './env.ts';
import { driveSettings } from './storage.ts';

/**
 * Notes、Account、Driveを、1つのサーバーにまとめる。アドレスを見て、どの製品として答えるかを決める。
 * 製品ごとのAPIは、それぞれの api にある。ここには、どの製品にも同じにかかることだけを置く。
 */

export interface AppDependencies {
  db: Database;
  verify: VerifyToken;
  env: ServerEnv;
  /** AIの仕事の渡し先。省くと、設定から決める。 */
  enqueue?: Enqueue | null;
  /** ファイルの置き場。省くと、設定から決める。 */
  files?: OpenedDrive | null;
  /** 相手ごとの上限。試験で差し替える。 */
  limits?: Limits;
  /** つなごうとしている外部のアプリを確かめる。試験で差し替える。 */
  findClient?: FindClient;
  /** 止めているかを確かめ直すまでの時間。試験で差し替える。 */
  pausesFreshMs?: number;
}

export function createApp({
  db,
  verify,
  env,
  enqueue = createQueue(env),
  files = openDrive(driveSettings(env)),
  limits = scaleLimits(LIMITS, env.LIMITS_SCALE),
  findClient,
  pausesFreshMs,
}: AppDependencies): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const entrance = createEntrance({ db, env, limits, stopWork, pausesFreshMs });
  const { places, limited, unlessPaused } = entrance;
  const { visiting } = limited;
  const recordings = enqueue !== null && files?.drive.holds('recordings') === true;
  const plus = plusOffer(env, recordings);
  const headersOf: Record<Product, MiddlewareHandler> = {
    account: protectPage(env, allowedAtAccount(env)),
    notes: protectPage(env, allowedAtNotes(env, files?.origin ?? null)),
    drive: protectPage(env, allowedAtDrive(files?.origin ?? null)),
  };

  app.use((c, next) => headersOf[places.productAt(c) ?? 'notes'](c, next));
  app.onError((error, c) =>
    respondWithError(
      c,
      error instanceof StorageFull
        ? storageFull(error)
        : error instanceof PaymentError
          ? paymentFailed(error)
          : error,
      c.get('identity')?.uid,
    ),
  );

  const api = new Hono<AppEnv>();

  api.use(async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  const small = limitBody(MAX_BODY_BYTES);
  // 手元の置き場。URLの中の印で守り、大きさも、そこで確かめる。本番では、Cloud Storageが受け取る。
  if (files?.routes) api.route(LOCAL_FILES, files.routes);
  // 取り込みの大きさは、だれが送ってきたかがわかってから、その道の中で確かめる。
  api.use((c, next) => (c.req.path.endsWith('/import') ? next() : small(c, next)));

  api.get('/health', visiting, (c) => c.json({ ok: true, version: env.APP_VERSION }));
  api.get('/ready', visiting, async (c) => {
    await db.execute(sql`select 1`);
    return c.json({ ok: true, version: env.APP_VERSION });
  });
  // ここから下は、製品のアドレスでだけ答える。Notesの画面に弱いところがあっても、アカウントのことはできない。
  api.use(places.only(...PRODUCTS));
  api.use(unlessPaused('service'));

  api.get('/config', visiting, (c) => {
    const { current, next } = termsOf(env);
    return c.json({
      urls: urlsOf(env),
      syncUrl: env.SYNC_URL,
      ai: enqueue !== null,
      recordings,
      images: files?.drive.holds('images') === true,
      tidying: canTidy(env, enqueue),
      inviteOnly: env.SIGNUP_MODE === 'invite',
      contactEmail: env.CONTACT_EMAIL ?? null,
      terms: current,
      nextTerms: next,
      usesBalance: enqueue !== null && hasBalance(policyOf(env)),
      plus,
      payments: describePayments(env),
      version: env.APP_VERSION,
    } satisfies PublicConfig);
  });

  api.route(
    '/',
    accountRoutes({ db, env, plus, verify, ...(findClient ? { findClient } : {}), ...entrance }),
  );
  api.route('/files', driveRoutes({ db, files, ...entrance }));
  api.route('/', notesRoutes({ db, env, enqueue, files, ...entrance }));

  api.all('*', visiting, () => {
    throw new AppError('not_found', 'このAPIはありません');
  });

  app.route('/api', api);
  app.route('/', oauthMetadata({ places, limited }));
  app.route('/', mcpRoutes({ db, env, ...entrance }));
  if (env.WEB_DIST) {
    app.use(visiting);
    serveWeb(app, env.WEB_DIST, Object.values(PAGES), (c) => {
      const product = places.productAt(c);
      // Cloud Runの番号のアドレスなど、決めていないアドレスでは、ログインできない。決めたアドレスへ送る。
      if (!product) return places.urlOf('notes', c.req.path);
      return PAGES[product];
    });
  }
  return app;
}

const PAGES = {
  account: 'account.html',
  notes: 'index.html',
  drive: 'drive.html',
} as const satisfies Record<Product, string>;
