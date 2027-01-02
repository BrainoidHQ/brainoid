import {
  address,
  addressShape,
  administrationShape,
  balanceShape,
  paymentShape,
  plusShape,
  withoutStandIn,
} from '@brainoid/account-core';
import { optional, serverShape, siteShape } from '@brainoid/shared-server';
import { z } from 'zod';

/** IAPが守っている、Cloud RunのサーバーかLBの裏側の名前。 */
const iapAudience = z
  .string()
  .regex(/^\/projects\/\d+\/(locations\/[^/]+\/services\/[^/]+|global\/backendServices\/\d+)$/);

/** 管理画面のサーバー。残高とクーポンの決まりは、画面とAPIのサーバーと同じ値にする。 */
const adminSchema = z.object({
  ...serverShape,
  ...siteShape,
  ...addressShape,
  ...administrationShape,
  ...balanceShape,
  ...plusShape,
  /** 利用を止めた人の、次の引き落としも止める。払ってもらうことはないので、鍵だけでよい。 */
  STRIPE_SECRET_KEY: paymentShape.STRIPE_SECRET_KEY,
  STRIPE_API_URL: paymentShape.STRIPE_API_URL,
  ADMIN_URL: address.default('http://admin.localhost:5173'),
  /** 管理画面の入口（admin/api/src/iap.ts）。空にできるのは、手元と試験だけ。 */
  IAP_AUDIENCE: optional(iapAudience),
});
export type AdminEnv = z.infer<typeof adminSchema>;

/** 入口を確かめないと、だれでも運営する人になれる。 */
export function parseAdminEnv(source: NodeJS.ProcessEnv): AdminEnv {
  const env = withoutStandIn(adminSchema.parse(source));
  if (env.NODE_ENV === 'production' && !env.IAP_AUDIENCE) {
    throw new Error('本番環境では、IAP_AUDIENCE に、IAPで保護するサーバーの名前を設定してください');
  }
  return env;
}
