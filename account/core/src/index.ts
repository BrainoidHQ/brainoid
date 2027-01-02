/**
 * Brainoid Account。いまは製品のAPIと同じサーバーの中で動くが、製品の側からは、ここにある関数だけを呼ぶ。
 * 表を直接読み書きせず、ここからは製品のコードを読み込まない。
 * いつか別のサーバーに分けるときは、この関数を、そのままAPIにする。
 */
export * from './balance/index.ts';
export type { AccountMessage } from './bus.ts';
export * from './connections/index.ts';
export {
  type AddressEnv,
  type Administration,
  address,
  addressShape,
  administrationShape,
  type BalanceEnv,
  balanceShape,
  type PaymentEnv,
  type PlusEnv,
  paymentShape,
  plusShape,
  providerShape,
  type SignInEnv,
  type SignupEnv,
  signInShape,
  signupShape,
  urlsOf,
  withoutEmulatorInProduction,
  withoutStandIn,
  withSafeAddresses,
  withWholePayment,
} from './env.ts';
export * from './guard/index.ts';
export * from './http/index.ts';
export * from './limits/index.ts';
export * from './login/index.ts';
export * from './payments/index.ts';
export * from './people/index.ts';
export * from './plus/index.ts';
export { purgeAccounts } from './purging.ts';
export { createToken, hashToken } from './tokens.ts';
