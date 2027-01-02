import type { PaymentState } from '@brainoid/account-contract';
import Stripe from 'stripe';

/** Stripeとのつなぎ目。Stripeの言葉から、このサービスの言葉への言い換えを、ここにまとめる。 */

/** Stripeに置いた商品の番号。account/infra/stripe.sh が、この番号で作る。 */
export const PLUS_PRODUCT = 'brainoid-plus';
export const BALANCE_PRODUCT = 'brainoid-ai-balance';
/** 引き落としの失敗や、知らせの遅れがあっても、この日数はPlusのままにする。 */
const GRACE_SECONDS = 7 * 24 * 60 * 60;
const TIMEOUT_MS = 8_000;

/** 運営する人に伝えることを、ログに残す。 */
export type Report = (details: object, message: string) => void;

/** Stripeに頼むのに要るもの。支払いを止めるだけなら、これで足りる。 */
export interface Cashier {
  stripe: Stripe;
  /** Accountのアドレス。Stripeの画面から、ここに戻る。同じStripeを使うほかのサービスとの、見分けにも使う。 */
  accountUrl: string;
  report: Report;
}

/** カードで払ってもらうのに要るもの。 */
export interface Card extends Cashier {
  webhookSecret: string;
  /** 解約やカードの変更の画面の設定。 */
  portal: string;
  /** 会費と、広くなる前とあとの大きさ（GB）。Plusのないサーバーならnull。 */
  plus: { yen: number; gb: number; freeGb: number } | null;
  /** 特定商取引法に基づく表記。 */
  disclosureUrl: string | null;
}

export function connectStripe(
  secretKey: string,
  /** 試験で使う、Stripeの代役。 */
  standInUrl: string | undefined,
): Stripe {
  const standIn = standInUrl ? new URL(standInUrl) : null;
  return new Stripe(secretKey, {
    timeout: TIMEOUT_MS,
    maxNetworkRetries: 1,
    telemetry: false,
    ...(standIn && { protocol: 'http', host: standIn.hostname, port: standIn.port }),
  });
}

/** 支払いのことで、頼みに応えられなかった。messageは、そのまま画面に出せる。 */
export class PaymentError extends Error {
  /** unavailableは、Stripeとつながらない。refusedは、いまのこの人にはできない。 */
  readonly reason: 'unavailable' | 'refused';

  constructor(reason: PaymentError['reason'], message: string) {
    super(message);
    this.name = 'PaymentError';
    this.reason = reason;
  }
}

/**
 * Stripeに頼む。うまくいかなければ、相手に見せる言葉に替える。
 * Stripeのエラーの文章には、渡したメールアドレスが入ることがあるので、ログには番号だけを残す。
 */
export async function ask<T>(
  { report }: Cashier,
  message: string,
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof Stripe.errors.StripeError)) throw error;
    const { type, code, param, statusCode, requestId } = error;
    report({ type, code, param, statusCode, requestId }, 'Stripeとの通信に失敗しました');
    throw new PaymentError('unavailable', message);
  }
}

/** Stripeに、もうないものを頼んだ。Stripeの画面で消したか、つなぐ先のアカウントを替えた。 */
export const isGone = (error: unknown) =>
  error instanceof Stripe.errors.StripeError && error.code === 'resource_missing';
/** つながったうえで、できないと断られた。もう一度頼んでも、変わらない。 */
export const isRefused = (error: unknown) =>
  error instanceof Stripe.errors.StripeInvalidRequestError;

/** お金が引き戻されていない異議申し立て。退けたものと、問い合わせだけのもの。 */
const NOT_TAKEN = /^(won|prevented|warning_)/;
/** 返せなかった返金。 */
const NOT_RETURNED = ['failed', 'canceled'];

/** 1回だけの支払いのうち、払った人に戻った額（円）。返金と、異議申し立てで引き戻された分を合わせる。 */
export async function readReturned(
  { stripe }: Cashier,
  payment: string,
): Promise<{ charge: string | null; yen: number }> {
  const { data: charges } = await stripe.charges.list({ payment_intent: payment, limit: 100 });
  const paid = charges.find(({ status }) => status === 'succeeded');
  if (!paid) return { charge: null, yen: 0 };
  const { id: charge, amount, amount_refunded, disputed } = paid;
  const refunds = amount_refunded ? (await stripe.refunds.list({ charge, limit: 100 })).data : [];
  const disputes = disputed ? (await stripe.disputes.list({ charge, limit: 100 })).data : [];
  const returned = [
    ...refunds.filter(({ status }) => !NOT_RETURNED.includes(status ?? '')),
    ...disputes.filter(({ status }) => !NOT_TAKEN.test(status)),
  ].reduce((sum, one) => sum + one.amount, 0);
  return { charge, yen: Math.min(amount, returned) };
}

export interface Subscription {
  id: string;
  state: PaymentState;
  yen: number;
  at: Date;
  usableUntil: Date;
}

/** 契約を読む。まだ払い終えていないものと、終わったものはnull。 */
export function readSubscription(subscription: Stripe.Subscription): Subscription | null {
  const [item] = subscription.items.data;
  if (!item) return null;
  // 無料の間（trialing）も、期間の終わりは、次に払う日になる。
  const { current_period_start: start, current_period_end: end } = item;
  const cancelsAt = subscription.cancel_at ?? (subscription.cancel_at_period_end ? end : null);
  const read = (state: PaymentState, at: number, usableUntil = at) => ({
    id: subscription.id,
    state,
    yen: item.price.unit_amount ?? 0,
    at: new Date(at * 1000),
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
