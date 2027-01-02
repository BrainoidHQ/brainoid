import type { PublicConfig } from '@brainoid/shared-contract';
import { AppError, log } from '@brainoid/shared-server';
import type { AddressEnv, PaymentEnv, PlusEnv } from '../env.ts';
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
export function connectCard(env: PaymentEnv & PlusEnv & AddressEnv): Card | null {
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
export const describePayments = (env: PaymentEnv): PublicConfig['payments'] =>
  env.STRIPE_SECRET_KEY
    ? {
        disclosureUrl: env.DISCLOSURE_URL ?? null,
        isTest: env.STRIPE_SECRET_KEY.includes('_test_'),
      }
    : null;

export const paymentFailed = ({ reason, message }: PaymentError) =>
  new AppError(reason === 'refused' ? 'bad_request' : 'payment_unavailable', message);

/** 画面で、Plusの説明に使う、会費と大きさ。 */
export const plusOffer = (env: PlusEnv): PublicConfig['plus'] =>
  env.STORAGE_GB_WITH_PLUS === undefined
    ? null
    : { yen: env.PLUS_YEN, gb: env.STORAGE_GB_WITH_PLUS, freeGb: env.STORAGE_GB_PER_PERSON };
