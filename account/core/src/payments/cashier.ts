import { type PlusOffer, type PublicConfig, plusBenefits } from '@brainoid/shared-contract';
import { AppError, log } from '@brainoid/shared-server';
import type { AddressEnv, PaymentEnv } from '../env.ts';
import {
  type Card,
  type Cashier,
  connectStripe,
  type PaymentError,
  type Report,
} from '../index.ts';

/** 支払いに要るものを、サーバーの設定からそろえる。支払いそのもの（account/core の payments）は、設定を知らない。 */

const report: Report = (details, message) => log.error(details, message);

/** 支払いを止めるのに要るもの。Stripeの設定がなければnull。 */
export const connectCashier = ({
  STRIPE_SECRET_KEY: key,
  STRIPE_API_URL,
  ACCOUNT_URL,
}: Pick<PaymentEnv, 'STRIPE_SECRET_KEY' | 'STRIPE_API_URL'> &
  Pick<AddressEnv, 'ACCOUNT_URL'>): Cashier | null =>
  key
    ? {
        stripe: connectStripe(key, STRIPE_API_URL),
        accountUrl: new URL(ACCOUNT_URL).origin,
        report,
      }
    : null;

/** カードで払ってもらうのに要るもの。設定がなければnullで、申し込みも入金もできない。 */
export function connectCard(env: PaymentEnv & AddressEnv, plus: PlusOffer | null): Card | null {
  const cashier = connectCashier(env);
  const { STRIPE_WEBHOOK_SECRET: webhookSecret, STRIPE_PORTAL: portal, DISCLOSURE_URL } = env;
  if (!cashier || !webhookSecret || !portal) return null;
  return {
    ...cashier,
    webhookSecret,
    portal,
    plus: plus && { yen: plus.yen, benefits: plusBenefits(plus) },
    disclosureUrl: DISCLOSURE_URL ?? null,
  };
}

/** 画面に伝える、支払いのこと。 */
export const describePayments = (env: PaymentEnv): PublicConfig['payments'] =>
  env.STRIPE_SECRET_KEY
    ? {
        disclosureUrl: env.DISCLOSURE_URL ?? null,
        isTest: env.STRIPE_SECRET_KEY.includes('_test_'),
      }
    : null;

export const paymentFailed = ({ reason, message }: PaymentError) =>
  new AppError(reason === 'refused' ? 'bad_request' : 'payment_unavailable', message);
