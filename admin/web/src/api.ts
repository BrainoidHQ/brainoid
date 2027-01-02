import type {
  Coupon,
  CreateCoupon,
  CreatedCoupon,
  UnusedBalance,
} from '@brainoid/account/contract';
import type {
  AdminConfig,
  Pausable,
  Pause,
  PeopleView,
  PersonUsage,
  Publication,
  PublicationStop,
  SignedOut,
} from '@brainoid/contract';
import { request } from '@brainoid/shared-web/api.ts';

/** 管理画面のサーバー（notes/apps/api/src/http/admin.ts）への問い合わせ。 */
export const adminApi = {
  config: () => request<AdminConfig>('GET', '/config'),

  // ---- どの製品でも同じもの ----
  findPeople: (view: PeopleView, query: string) =>
    request<PersonUsage[]>('POST', '/people/find', { view, query }),
  stopPerson: (id: string, reason: string) =>
    request<void>('PUT', `/people/${id}/stop`, { reason }),
  restorePerson: (id: string) => request<void>('DELETE', `/people/${id}/stop`),
  giveBalance: (id: string, yen: number) => request<void>('POST', `/people/${id}/balance`, { yen }),
  getUnused: () => request<UnusedBalance>('GET', '/balance/unused'),
  listCoupons: () => request<Coupon[]>('GET', '/coupons'),
  createCoupon: (input: CreateCoupon) => request<CreatedCoupon>('POST', '/coupons', input),
  revokeCoupon: (id: string) => request<void>('DELETE', `/coupons/${id}`),
  listPauses: () => request<Pause[]>('GET', '/pauses'),
  pause: (what: Pausable) => request<void>('PUT', `/pauses/${what}`),
  resume: (what: Pausable) => request<void>('DELETE', `/pauses/${what}`),
  signEveryoneOut: () => request<SignedOut>('DELETE', '/logins'),

  // ---- Brainoid Notes ----
  findPublication: (url: { slug: string; title: string }) =>
    request<Publication>('GET', `/notes/publications?${new URLSearchParams(url)}`),
  stopPublication: (noteId: string, reason: string) =>
    request<Publication>('POST', `/notes/publications/${noteId}/stop`, { reason }),
  listPublicationStops: () => request<PublicationStop[]>('GET', '/notes/publications/stops'),
  liftPublicationStop: (id: string) => request<void>('DELETE', `/notes/publications/stops/${id}`),
};
