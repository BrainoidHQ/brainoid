import { hasBalance, PaymentError, unusedDeposits } from '@brainoid/account';
import { createCouponSchema, giveSchema, type UnusedBalance } from '@brainoid/account/contract';
import {
  type AdminConfig,
  findPeopleSchema,
  type Pausable,
  pausableSchema,
  type SignedOut,
  stopPersonSchema,
  stopPublicationSchema,
} from '@brainoid/contract';
import { sql } from 'drizzle-orm';
import { type Context, Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { policyOf } from '../ai/spending.ts';
import { makeCoupon, showCoupons, withdrawCoupon } from '../auth/coupons.ts';
import { IAP_HEADER, type VerifyOperator } from '../auth/iap.ts';
import { findPeople, giveBalance, restorePerson, stopPerson } from '../auth/people.ts';
import { findOperator, isAdmin } from '../auth/users.ts';
import type { Database } from '../db/client.ts';
import { type AdminEnv, urlsOf } from '../env.ts';
import { plusOffer } from '../files/space.ts';
import { pause, resume, signEveryoneOut } from '../guard/emergency.ts';
import { listPauses } from '../guard/pauses.ts';
import { findPublication, liftStop, listStops, stopPublication } from '../notes/stopping.ts';
import { AppError, respondWithError, Suspicious } from './errors.ts';
import { protectPage } from './headers.ts';
import { connectCashier, paymentFailed } from './payments.ts';
import { isOwnPage } from './places.ts';
import { limitBody, MAX_BODY_BYTES, readId, readJson } from './reading.ts';
import { serveWeb } from './web.ts';

/**
 * 運営する人だけが使う、管理画面のサーバー。どの製品の管理も、ここに集める。
 *
 * 守りは2重。入口（Identity-Aware Proxy）が、許したGoogleアカウントだけを通す。ここでは、入口を通った
 * 証明書と、運営する人か（ADMIN_EMAILS）を、毎回確かめる。Brainoidのログインは使わない。
 * 入口は、サーバーの全体にかかる。だれでも開けるNotesとは、サーバーを分けるしかない。
 *
 * 1人ごとの上限（limiting.ts）はない。届くのは、運営する人からのものだけなので。
 */
export interface AdminDependencies {
  db: Database;
  env: AdminEnv;
  verify: VerifyOperator;
}

type Env = {
  Variables: {
    /** 入口で確かめられた、Googleアカウントのメールアドレス。 */
    email: string;
    /** 利用者としての番号。だれがしたかを、記録に残すのに使う。 */
    operatorId: string;
  };
};

export function createAdminApp({ db, env, verify }: AdminDependencies): Hono<Env> {
  const home = new URL(env.ADMIN_URL);
  const cashier = connectCashier(env);
  const app = new Hono<Env>();
  app.use(protectPage(env));
  app.onError((error, c) =>
    respondWithError(c, error instanceof PaymentError ? paymentFailed(error) : error),
  );

  // Cloud Runが、動いているかを内側から確かめる。入口を通らないので、証明書もない。
  app.get('/api/health', (c) => c.json({ ok: true, version: env.APP_VERSION }));
  app.get('/api/ready', async (c) => {
    await db.execute(sql`select 1`);
    return c.json({ ok: true, version: env.APP_VERSION });
  });

  // ここから下は、画面のファイルも、入口を通った人にだけ渡す。
  app.use(async (c, next) => {
    c.set('email', await verify(c.req.header(IAP_HEADER)));
    await next();
  });

  /** 運営する人が、この画面から呼んだことを確かめる。 */
  const operating = createMiddleware<Env>(async (c, next) => {
    // 入口のログインはcookieなので、ほかのサイトの画面が呼んでも付いてくる。
    if (!isOwnPage(c, home)) {
      throw new Suspicious('foreign-page', 'forbidden', 'この画面からこの操作はできません');
    }
    const email = c.get('email');
    if (!isAdmin({ email }, env)) {
      throw new Suspicious(
        'not-operator',
        'forbidden',
        `${email}は、運営者として登録されていません`,
      );
    }
    c.set('operatorId', (await findOperator(db, email)).id);
    await next();
  });

  const api = new Hono<Env>()
    .use(async (c, next) => {
      c.header('Cache-Control', 'no-store');
      await next();
    })
    .use(limitBody(MAX_BODY_BYTES), operating)
    .get('/config', (c) =>
      c.json({
        urls: urlsOf(env),
        contactEmail: env.CONTACT_EMAIL ?? null,
        usesBalance: hasBalance(policyOf(env)),
        plus: plusOffer(env),
      } satisfies AdminConfig),
    )

    // ---- どの製品でも同じもの ----
    // 探す言葉はメールアドレスなので、アクセスログに残るURLには載せず、本文で受け取る。
    .post('/people/find', async (c) => {
      const { view, query } = await readJson(c, findPeopleSchema);
      return c.json(await findPeople(db, env, view, query));
    })
    .put('/people/:userId/stop', async (c) => {
      const { reason } = await readJson(c, stopPersonSchema);
      const target = readId(c.req.param('userId'));
      await stopPerson(db, env, cashier, c.get('operatorId'), target, reason);
      return c.body(null, 204);
    })
    .delete('/people/:userId/stop', async (c) => {
      await restorePerson(db, c.get('operatorId'), readId(c.req.param('userId')));
      return c.body(null, 204);
    })
    .post('/people/:userId/balance', async (c) => {
      const { yen } = await readJson(c, giveSchema);
      const target = readId(c.req.param('userId'));
      await giveBalance(db, env, c.get('operatorId'), target, yen);
      return c.body(null, 204);
    })
    .get('/balance/unused', async (c) =>
      c.json({ yen: await unusedDeposits(db) } satisfies UnusedBalance),
    )
    .get('/coupons', async (c) => c.json(await showCoupons(db)))
    .post('/coupons', async (c) => {
      const input = await readJson(c, createCouponSchema);
      return c.json(await makeCoupon(db, env, c.get('operatorId'), input), 201);
    })
    .delete('/coupons/:couponId', async (c) => {
      await withdrawCoupon(db, readId(c.req.param('couponId')));
      return c.body(null, 204);
    })

    // 問題が起きたときに、機能を止めて、戻す。
    .get('/pauses', async (c) => c.json(await listPauses(db)))
    .put('/pauses/:what', async (c) => {
      await pause(db, c.get('operatorId'), readPausable(c));
      return c.body(null, 204);
    })
    .delete('/pauses/:what', async (c) => {
      await resume(db, c.get('operatorId'), readPausable(c));
      return c.body(null, 204);
    })
    .delete('/logins', async (c) =>
      c.json({ count: await signEveryoneOut(db, c.get('operatorId')) } satisfies SignedOut),
    )

    // ---- Brainoid Notes ----
    .get('/notes/publications', async (c) =>
      c.json(await findPublication(db, c.req.query('slug') ?? '', c.req.query('title') ?? '')),
    )
    .post('/notes/publications/:noteId/stop', async (c) => {
      const { reason } = await readJson(c, stopPublicationSchema);
      const noteId = readId(c.req.param('noteId'));
      return c.json(await stopPublication(db, c.get('operatorId'), noteId, reason));
    })
    .get('/notes/publications/stops', async (c) => c.json(await listStops(db)))
    .delete('/notes/publications/stops/:stopId', async (c) => {
      await liftStop(db, readId(c.req.param('stopId')));
      return c.body(null, 204);
    })

    .all('*', () => {
      throw new AppError('not_found', 'このAPIはありません');
    });
  app.route('/api', api);

  if (env.WEB_DIST) {
    // 決めていないアドレスで開くと、操作を断ることになる。決めたアドレスへ送る。
    serveWeb(app, env.WEB_DIST, (c) =>
      new URL(c.req.url).host === home.host ? 'admin.html' : new URL(home.origin + c.req.path),
    );
  }
  return app;
}

function readPausable(c: Context): Pausable {
  const what = pausableSchema.safeParse(c.req.param('what'));
  if (!what.success)
    throw new AppError('not_found', '停止できる機能の中に、指定されたものがありません');
  return what.data;
}
