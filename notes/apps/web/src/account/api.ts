import type {
  AiAccount,
  BalanceNotice,
  Coupon,
  CouponPreview,
  CreateCoupon,
  CreatedCoupon,
  UsedCoupon,
  UsePage,
} from '@brainoid/account/contract';
import { request } from '../api.ts';
import { getTerms } from '../terms.ts';

/** AIの残高の問い合わせ。Accountの画面が使うので、ノートやプロジェクトのことは何も読み込まない。 */
export const accountApi = {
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
/** 残高が出る場所。Notesの画面から開くと、Accountの同じ場所へ移る（app.tsx）。 */
export const BALANCE_PATH = '/account#balance';
