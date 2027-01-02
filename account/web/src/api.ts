import type {
  AccountNotice,
  AiAccount,
  ConnectionList,
  ConnectionPreview,
  ConnectionReply,
  ConnectionRequest,
  CouponPreview,
  LoginDevice,
  PaymentPage,
  Plus,
  ProfileUpdate,
  SignInServices,
  UsedCoupon,
  UsePage,
  Withdrawal,
} from '@brainoid/account-contract';
import type { Me } from '@brainoid/shared-contract';
import { request } from '@brainoid/shared-web/api.ts';
import { getTerms } from '@brainoid/shared-web/terms.ts';

/** Accountの問い合わせ。ノートやプロジェクトのことは、何も読み込まない。 */
export const accountApi = {
  // ログインと端末、本人のこと、退会は、Accountのアドレスでだけ答える。tokenは、サービスでログインした証拠。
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

  // 外部のアプリと連携すること。requestは、アプリがURLに付けてきた頼みを、そのまま送り返すもの。
  listConnections: () => request<ConnectionList>('GET', '/account/connections'),
  previewConnection: (asked: ConnectionRequest) =>
    request<ConnectionPreview>('POST', '/account/connections/preview', { request: asked }),
  refuseConnection: (asked: ConnectionRequest) =>
    request<ConnectionReply>('POST', '/account/connections/refusal', { request: asked }),
  allowConnection: (asked: ConnectionRequest, projectIds: string[]) =>
    request<ConnectionReply>('POST', '/account/connections', { request: asked, projectIds }),
  changeConnection: (id: string, projectIds: string[]) =>
    request<void>('PUT', `/account/connections/${id}/projects`, { projectIds }),
  endConnection: (id: string) => request<void>('DELETE', `/account/connections/${id}`),

  getBalance: () => request<AiAccount>('GET', '/account/balance'),
  listUses: (after: string) =>
    request<UsePage>('GET', `/account/balance/uses?${new URLSearchParams({ after })}`),
  setAutoLimit: (yen: number) => request<AiAccount>('PUT', '/account/balance/auto-limit', { yen }),
  getNotice: () => request<{ notice: AccountNotice | null }>('GET', '/account/notice'),
  dismissNotice: (notice: AccountNotice) => request<void>('DELETE', `/account/notice/${notice}`),
  getPlus: () => request<Plus>('GET', '/account/plus'),

  // 払う画面も、解約の画面も、Stripeが出す。受け取ったURLへ移る。
  startPlus: () => request<PaymentPage>('POST', '/account/payments/plus'),
  startDeposit: (yen: number) => request<PaymentPage>('POST', '/account/payments/deposit', { yen }),
  openPayment: (to: 'all' | 'cancel') =>
    request<PaymentPage>('POST', '/account/payments/open', { to }),
  refreshPayments: () => request<void>('POST', '/account/payments/refresh'),

  previewCoupon: (token: string) =>
    request<CouponPreview>('POST', '/account/coupons/preview', { token }),
  applyCoupon: (token: string) =>
    request<UsedCoupon>('POST', '/account/coupons/apply', {
      token,
      agreedTerms: getTerms()?.version,
    }),
};

export const balanceKey = ['account', 'balance'];
export const plusKey = ['account', 'plus'];
export const noticeKey = ['account', 'notice'];
