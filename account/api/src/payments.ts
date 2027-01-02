import { depositSchema, openPaymentSchema, type PaymentPage } from '@brainoid/account-contract';
import type { AppEnv, BalanceEnv, Entrance } from '@brainoid/account-core';
import {
  type Card,
  catchUp,
  ensureAccount,
  openPayment,
  PaymentError,
  receiveDeposits,
  receiveEvent,
  refreshPayment,
  showPlus,
  startDeposit,
  startPlus,
} from '@brainoid/account-core';
import type { Database } from '@brainoid/shared-server';
import { AppError, readJson } from '@brainoid/shared-server';
import { type Context, Hono } from 'hono';

/** カードでの支払いの入口。支払いそのものはAccount（account/core）が持ち、ここでは、設定と、だれが頼んだかだけを渡す。 */

export interface PaymentDependencies
  extends Pick<Entrance, 'limited' | 'members' | 'unlessPaused'> {
  db: Database;
  env: BalanceEnv;
  card: Card | null;
}

/** Brainoid Plusの様子。払うはずの日を過ぎていれば、Stripeに聞き直してから返す。 */
export const plusRoutes = ({ db, card, members }: PaymentDependencies) =>
  new Hono<AppEnv>().get('/', ...members, async (c) => {
    const { id } = c.get('user');
    if (card) await catchUp(db, card, id);
    return c.json(await showPlus(db, id));
  });

export function paymentRoutes({
  db,
  env,
  card,
  limited,
  members,
  unlessPaused,
}: PaymentDependencies) {
  /** 運営する人が、カードでの支払いを止めていない間だけ通す。 */
  const open = unlessPaused('payments');
  const needCard = () => {
    if (card) return card;
    throw new AppError('payment_unavailable', '現在、カードでの支払いを受け付けていません');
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
        throw new AppError('bad_request', 'このサーバーは残高を使わない設定になっています');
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
