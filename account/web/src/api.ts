import type {
  AiAccount,
  BalanceNotice,
  Coupon,
  CouponPreview,
  CreateCoupon,
  CreatedCoupon,
  LoginDevice,
  SignInServices,
  UsedCoupon,
  UsePage,
} from '@brainoid/account/contract';
import type { Me, ProfileUpdate, Withdrawal } from '@brainoid/shared-contract';
import { request } from '@brainoid/shared-web/api.ts';
import { getTerms } from '@brainoid/shared-web/terms.ts';

/** Accountの問い合わせ。ノートやプロジェクトのことは、何も読み込まない。 */
export const accountApi = {
  // ログインと端末、本人のこと、退会は、Accountの住所でだけ答える。tokenは、サービスでログインした証拠。
  getSignInServices: () => request<SignInServices>('GET', '/login/services'),
  signIn: (token: string) => request<void>('POST', '/login', { token }),
  signInAgain: (token: string) => request<void>('POST', '/login/again', { token }),
  listDevices: () => request<LoginDevice[]>('GET', '/login/devices'),
  signOutDevice: (id: string) => request<void>('DELETE', `/login/devices/${id}`),
  signOutOthers: () => request<void>('DELETE', '/login/devices'),
  updateProfile: (profile: ProfileUpdate) => request<Me>('PUT', '/account/profile', profile),
  changeUsername: (username: string) => request<Me>('PATCH', '/account', { username }),
  previewWithdrawal: () => request<Withdrawal>('GET', '/account/withdrawal'),
  withdraw: () => request<void>('DELETE', '/account'),

  getBalance: () => request<AiAccount>('GET', '/account/balance'),
  listUses: (after: string) =>
    request<UsePage>('GET', `/account/balance/uses?${new URLSearchParams({ after })}`),
  setAutoLimit: (yen: number) => request<AiAccount>('PUT', '/account/balance/auto-limit', { yen }),
  getNotice: () => request<{ notice: BalanceNotice | null }>('GET', '/account/balance/notice'),
  dismissNotice: () => request<void>('DELETE', '/account/balance/notice'),

  previewCoupon: (token: string) =>
    request<CouponPreview>('POST', '/account/coupons/preview', { token }),
  applyCoupon: (token: string) =>
    request<UsedCoupon>('POST', '/account/coupons/apply', {
      token,
      agreedTerms: getTerms()?.version,
    }),

  listCoupons: () => request<Coupon[]>('GET', '/admin/coupons'),
  createCoupon: (input: CreateCoupon) => request<CreatedCoupon>('POST', '/admin/coupons', input),
  revokeCoupon: (id: string) => request<void>('DELETE', `/admin/coupons/${id}`),
  giveBalance: (personId: string, yen: number) =>
    request<void>('POST', `/admin/people/${personId}/balance`, { yen }),
};

export const balanceKey = ['account', 'balance'];
export const noticeKey = ['account', 'notice'];
