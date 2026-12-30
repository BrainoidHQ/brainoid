import type { CardPlan, PaymentState } from '@brainoid/contract';
import Stripe from 'stripe';
import type { ServerEnv } from '../env.ts';
import { AppError } from '../http/errors.ts';
import { log } from '../log.ts';

/** Stripeとのつなぎ目。料金の決まりと、Stripeの言葉からこのサービスの言葉への言い換えを、ここにまとめる。 */

export interface Card {
  stripe: Stripe;
  plan: CardPlan;
  webhookSecret: string;
  portal: string;
  appUrl: string;
}

/** Stripeに置いた商品の番号。infra/stripe.shが、この番号で作る。 */
export const PRODUCT = 'brainoid-notes-ai';
/** 引き落としの失敗や、知らせの遅れがあっても、この日数はAIプランのままにする。 */
const GRACE_SECONDS = 7 * 24 * 60 * 60;
const TIMEOUT_MS = 8_000;

/** 設定がなければnull。そのときは、カードで申し込めない。 */
export function connectCard(env: ServerEnv): Card | null {
  const { STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, STRIPE_PORTAL, AI_PLAN_YEN, APP_URL } = env;
  if (!(STRIPE_SECRET_KEY && STRIPE_WEBHOOK_SECRET && STRIPE_PORTAL && AI_PLAN_YEN && APP_URL)) {
    return null;
  }
  const standIn = env.STRIPE_API_URL ? new URL(env.STRIPE_API_URL) : null;
  return {
    stripe: new Stripe(STRIPE_SECRET_KEY, {
      timeout: TIMEOUT_MS,
      maxNetworkRetries: 1,
      telemetry: false,
      ...(standIn && { protocol: 'http', host: standIn.hostname, port: standIn.port }),
    }),
    plan: {
      yen: AI_PLAN_YEN,
      times:
        env.AI_FREE_MONTHLY_USD > 0
          ? Math.floor(env.AI_PLAN_MONTHLY_USD / env.AI_FREE_MONTHLY_USD)
          : null,
      disclosureUrl: env.DISCLOSURE_URL ?? null,
      isTest: STRIPE_SECRET_KEY.includes('_test_'),
    },
    webhookSecret: STRIPE_WEBHOOK_SECRET,
    portal: STRIPE_PORTAL,
    appUrl: APP_URL.replace(/\/$/, ''),
  };
}

/**
 * Stripeに頼む。うまくいかなければ、相手に見せる言葉に替える。
 * Stripeのエラーの文章には、渡したメールアドレスが入ることがあるので、ログには番号だけを残す。
 */
export async function withStripe<T>(message: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof Stripe.errors.StripeError)) throw error;
    const { type, code, param, statusCode, requestId } = error;
    log.error({ type, code, param, statusCode, requestId }, 'Stripeとのやり取りに失敗しました');
    throw new AppError('payment_unavailable', message);
  }
}

/** Stripeに、もうないものを頼んだ。Stripeの画面で消したか、つなぐ先のアカウントを替えた。 */
export const isGone = (error: unknown) =>
  error instanceof Stripe.errors.StripeError && error.code === 'resource_missing';

export interface Subscription {
  id: string;
  state: PaymentState;
  yen: number;
  at: Date;
  /** 払い終えた1か月の始まり。 */
  since: Date;
  /** AIプランを使わせる期限。 */
  usableUntil: Date;
}

/** 契約を読む。まだ払い終えていないものと、終わったものはnull。 */
export function readSubscription(subscription: Stripe.Subscription): Subscription | null {
  const [item] = subscription.items.data;
  if (!item) return null;
  const { current_period_start: start, current_period_end: end } = item;
  const cancelsAt = subscription.cancel_at ?? (subscription.cancel_at_period_end ? end : null);
  const read = (state: PaymentState, at: number, usableUntil = at) => ({
    id: subscription.id,
    state,
    yen: item.price.unit_amount ?? 0,
    at: new Date(at * 1000),
    since:
      state === 'failing'
        ? monthBefore(start, subscription.billing_cycle_anchor)
        : new Date(start * 1000),
    usableUntil: new Date(usableUntil * 1000),
  });
  switch (subscription.status) {
    case 'active':
    case 'trialing':
      return cancelsAt ? read('canceling', cancelsAt) : read('renewing', end, end + GRACE_SECONDS);
    // 引き落とせなくても、Stripeの中の期間は先に進んでいる。払えなかった月の、始まりから数える。
    case 'past_due':
      return read(
        'failing',
        Math.min(start + GRACE_SECONDS, cancelsAt ?? Number.POSITIVE_INFINITY),
      );
    default:
      return null;
  }
}

/**
 * 1つ前の期間の始まり。Stripeと同じく、協定世界時で数える。
 * 31日に申し込んだ人の期間は、短い月だけ月末に早まるので、申し込んだ日（anchor）に戻してから数える。
 */
function monthBefore(start: number, anchor: number): Date {
  const before = new Date(start * 1000);
  // 0日は、前の月の最後の日。
  before.setUTCDate(0);
  before.setUTCDate(Math.min(before.getUTCDate(), new Date(anchor * 1000).getUTCDate()));
  return before;
}
