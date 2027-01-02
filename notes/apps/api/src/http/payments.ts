import {
  type Card,
  type Cashier,
  catchUp,
  connectStripe,
  openPayment,
  PaymentError,
  type Report,
  receiveDeposits,
  receiveEvent,
  refreshPayment,
  showPlus,
  startDeposit,
  startPlus,
} from '@brainoid/account';
import { depositSchema, openPaymentSchema, type PaymentPage } from '@brainoid/account/contract';
import type { PublicConfig } from '@brainoid/contract';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { ensureAccount } from '../ai/spending.ts';
import type { Database } from '../db/client.ts';
import type { AdminEnv, ServerEnv } from '../env.ts';
import { plusOffer } from '../files/space.ts';
import { log } from '../log.ts';
import type { AppEnv } from './app.ts';
import { AppError } from './errors.ts';
import type { HttpLimits } from './limiting.ts';
import { readJson } from './reading.ts';

/** カードでの支払いの入口。支払いそのものはAccount（account/core）が持ち、ここでは、設定と、だれが頼んだかだけを渡す。 */

const report: Report = (details, message) => log.error(details, message);

/** 支払いを止めるのに要るもの。Stripeの設定がなければnull。 */
export const connectCashier = ({
  STRIPE_SECRET_KEY: key,
  STRIPE_API_URL,
  ACCOUNT_URL,
}: Pick<AdminEnv, 'STRIPE_SECRET_KEY' | 'STRIPE_API_URL' | 'ACCOUNT_URL'>): Cashier | null =>
  key
    ? {
        stripe: connectStripe(key, STRIPE_API_URL),
        accountUrl: new URL(ACCOUNT_URL).origin,
        report,
      }
    : null;

/** カードで払ってもらうのに要るもの。設定がなければnullで、申し込みも入金もできない。 */
export function connectCard(env: ServerEnv): Card | null {
  const cashier = connectCashier(env);
  const { STRIPE_WEBHOOK_SECRET: webhookSecret, STRIPE_PORTAL: portal, DISCLOSURE_URL } = env;
  if (!cashier || !webhookSecret || !portal) return null;
  return {
    ...cashier,
    webhookSecret,
    portal,
    plus: plusOffer(env),
    disclosureUrl: DISCLOSURE_URL ?? null,
  };
}

/** 画面に伝える、支払いのこと。 */
export const describePayments = (env: ServerEnv): PublicConfig['payments'] =>
  env.STRIPE_SECRET_KEY
    ? {
        disclosureUrl: env.DISCLOSURE_URL ?? null,
        isTest: env.STRIPE_SECRET_KEY.includes('_test_'),
      }
    : null;

export const paymentFailed = ({ reason, message }: PaymentError) =>
  new AppError(reason === 'refused' ? 'bad_request' : 'payment_unavailable', message);

export interface PaymentDependencies {
  db: Database;
  env: ServerEnv;
  card: Card | null;
  limited: HttpLimits;
  /** ログインしている、登録済みの人だけを通す。 */
  members: readonly [MiddlewareHandler<AppEnv>, MiddlewareHandler<AppEnv>];
  /** 運営する人が、カードでの支払いを止めていない間だけ通す。 */
  open: MiddlewareHandler;
}

/** Brainoid Plusの様子。払うはずの日を過ぎていれば、Stripeに聞き直してから返す。 */
export const plusRoutes = ({ db, card, members }: PaymentDependencies) =>
  new Hono<AppEnv>().get('/', ...members, async (c) => {
    const { id } = c.get('user');
    if (card) await catchUp(db, card, id);
    return c.json(await showPlus(db, id));
  });

export function paymentRoutes({ db, env, card, limited, members, open }: PaymentDependencies) {
  const needCard = () => {
    if (card) return card;
    throw new AppError('payment_unavailable', 'いまは、カードでの支払いを受け付けていません');
  };
  /** 払う人。支払いの記録は、残高の持ち主に付く。 */
  const payerOf = async (c: Context<AppEnv>) => {
    const { id, email } = c.get('user');
    await ensureAccount(db, env, id);
    return { personId: id, email };
  };

  const own = new Hono<AppEnv>()
    .use(...members)
    .post('/plus', open, limited.changing(10), async (c) =>
      c.json((await startPlus(db, needCard(), await payerOf(c))) satisfies PaymentPage),
    )
    .post('/deposit', open, limited.changing(10), async (c) => {
      const { yen } = await readJson(c, depositSchema);
      if (!env.AI_YEN_PER_USD) {
        throw new AppError('bad_request', 'このサーバーは、残高を使わない設定になっています');
      }
      return c.json(
        (await startDeposit(db, needCard(), await payerOf(c), yen)) satisfies PaymentPage,
      );
    })
    .post('/open', limited.changing(10), async (c) => {
      const { to } = await readJson(c, openPaymentSchema);
      return c.json(
        (await openPayment(db, needCard(), c.get('user').id, to)) satisfies PaymentPage,
      );
    })
    // Stripeの画面から戻ったとき。知らせが届く前でも、払ったことがわかるようにする。
    .post('/refresh', limited.changing(5), async (c) => {
      const { id } = c.get('user');
      await refreshPayment(db, needCard(), id);
      await receiveDeposits(db, needCard(), id);
      return c.body(null, 204);
    });

  return (
    new Hono<AppEnv>()
      // Stripeが呼ぶ。だれでも呼べるので、署名を確かめてから中身を読む。
      .post('/events', async (c) => {
        const body = await c.req.text();
        try {
          await receiveEvent(db, needCard(), body, c.req.header('Stripe-Signature') ?? '');
        } catch (error) {
          if (error instanceof PaymentError && error.reason === 'refused') limited.countStranger(c);
          throw error;
        }
        return c.body(null, 204);
      })
      .route('/', own)
  );
}
