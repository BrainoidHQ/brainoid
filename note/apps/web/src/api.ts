import type {
  AccountPlan,
  Agent,
  AgentCheck,
  AgentPermission,
  Chat,
  ChatSummary,
  Coupon,
  CouponPreview,
  CreateCoupon,
  CreatedCoupon,
  CreatedInvite,
  DeletedPage,
  ErrorBody,
  ErrorCode,
  ImportPages,
  ImportResult,
  Invite,
  InvitePreview,
  LinkSuggestion,
  Me,
  Member,
  PageClass,
  PageCollection,
  PageKind,
  PageList,
  PageOrigin,
  PageSummary,
  PageVersion,
  PageVersionContent,
  PeopleView,
  PersonUsage,
  ProjectSummary,
  Publication,
  PublicationStop,
  PublicConfig,
  PublicPage,
  RelatedPages,
  Reply,
  Rewrite,
  RewriteRequest,
  Role,
  SearchPage,
  UndoneRun,
  UsedCoupon,
  Withdrawal,
} from '@brainoid/contract';

/** 画面にそのまま出せる失敗。messageはサーバーが書いた文章か、通信の失敗。 */
export class ApiError extends Error {
  readonly code: ErrorCode | 'offline';
  /** サーバーが、これだけ待ってから試してほしいと言った時間。言わなければ0。 */
  readonly retryAfterMs: number;

  constructor(code: ErrorCode | 'offline', message: string, retryAfterMs = 0) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

/** 少し待てば通るはずの断られ方か。長く待つものは、待たずに、そのまま伝える。 */
export const isBriefWait = (error: unknown, limitMs: number): error is ApiError =>
  error instanceof ApiError && error.code === 'too_many_requests' && error.retryAfterMs <= limitMs;

export interface Identity {
  uid: string;
  token: string;
}
type GetIdentity = (forceRefresh?: boolean) => Promise<Identity | null>;
let getIdentity: GetIdentity = async () => null;
export function authorizeWith(provider: GetIdentity): void {
  getIdentity = provider;
}
/** いまログインしている人。ほかのタブで入れ替わることもある。 */
export const currentIdentity: GetIdentity = (forceRefresh) => getIdentity(forceRefresh);

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const identity = await getIdentity();
  const response = await fetch(`/api${path}`, {
    method,
    headers: {
      ...(identity ? { Authorization: `Bearer ${identity.token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }).catch(() => {
    throw new ApiError('offline', 'つながりません。通信の状態を確かめて、もう一度試してください');
  });
  if (response.ok) return response;
  const json: unknown = await response.json().catch(() => null);
  const error = (json as ErrorBody | null)?.error;
  throw new ApiError(
    error?.code ?? 'internal',
    error?.message ?? 'サーバーが応答しません。少し待ってから、もう一度試してください',
    Number(response.headers.get('Retry-After') ?? 0) * 1000,
  );
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await send(method, path, body);
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

const project = (slug: string) => `/projects/${encodeURIComponent(slug)}`;
const page = (slug: string, pageId: string) => `${project(slug)}/pages/${pageId}`;

export const api = {
  config: () => request<PublicConfig>('GET', '/config'),
  openSession: () => request<Me>('POST', '/session'),
  changeUsername: (username: string) => request<Me>('PATCH', '/account', { username }),
  previewWithdrawal: () => request<Withdrawal>('GET', '/account/withdrawal'),
  withdraw: () => request<void>('DELETE', '/account'),
  getAccountPlan: () => request<AccountPlan>('GET', '/account/plan'),

  previewCoupon: (token: string) => request<CouponPreview>('POST', '/coupons/preview', { token }),
  applyCoupon: (token: string) => request<UsedCoupon>('POST', '/coupons/apply', { token }),
  listCoupons: () => request<Coupon[]>('GET', '/admin/coupons'),
  createCoupon: (input: CreateCoupon) => request<CreatedCoupon>('POST', '/admin/coupons', input),
  revokeCoupon: (id: string) => request<void>('DELETE', `/admin/coupons/${id}`),

  findPeople: (view: PeopleView, query: string) =>
    request<PersonUsage[]>('POST', '/admin/people/find', { view, query }),
  stopPerson: (id: string, reason: string) =>
    request<void>('PUT', `/admin/people/${id}/stop`, { reason }),
  restorePerson: (id: string) => request<void>('DELETE', `/admin/people/${id}/stop`),

  findPublication: (publicId: string) =>
    request<Publication>('GET', `/admin/publications/${publicId}`),
  stopPublication: (publicId: string, reason: string) =>
    request<Publication>('POST', `/admin/publications/${publicId}/stop`, { reason }),
  listPublicationStops: () => request<PublicationStop[]>('GET', '/admin/publications/stops'),
  liftPublicationStop: (id: string) => request<void>('DELETE', `/admin/publications/stops/${id}`),

  listProjects: () => request<ProjectSummary[]>('GET', '/projects'),
  createProject: (name: string) => request<ProjectSummary>('POST', '/projects', { name }),
  getProject: (slug: string) => request<ProjectSummary>('GET', project(slug)),
  updateProject: (slug: string, changes: { name?: string; slug?: string; ai?: boolean }) =>
    request<ProjectSummary>('PATCH', project(slug), changes),
  deleteProject: (slug: string) => request<void>('DELETE', project(slug)),
  restoreProject: (slug: string) => request<ProjectSummary>('POST', `${project(slug)}/restore`),

  listMembers: (slug: string) => request<Member[]>('GET', `${project(slug)}/members`),
  changeRole: (slug: string, userId: string, role: Role) =>
    request<void>('PATCH', `${project(slug)}/members/${userId}`, { role }),
  removeMember: (slug: string, userId: string) =>
    request<void>('DELETE', `${project(slug)}/members/${userId}`),

  listInvites: (slug: string) => request<Invite[]>('GET', `${project(slug)}/invites`),
  createInvite: (slug: string) => request<CreatedInvite>('POST', `${project(slug)}/invites`),
  revokeInvite: (slug: string, id: string) =>
    request<void>('DELETE', `${project(slug)}/invites/${id}`),
  previewInvite: (token: string) => request<InvitePreview>('POST', '/invites/preview', { token }),
  acceptInvite: (token: string) => request<{ slug: string }>('POST', '/invites/accept', { token }),

  listPages: (slug: string, after: string | null) =>
    request<PageList>(
      'GET',
      `${project(slug)}/pages?${new URLSearchParams({ after: after ?? '' })}`,
    ),
  search: (slug: string, query: string, skip: number) =>
    request<SearchPage>(
      'GET',
      `${project(slug)}/search?${new URLSearchParams({ q: query, skip: String(skip) })}`,
    ),
  getRelated: (slug: string, title: string, isAll: boolean) =>
    request<RelatedPages>(
      'GET',
      `${project(slug)}/related?${new URLSearchParams({ title, all: isAll ? '1' : '' })}`,
    ),
  getCollection: (slug: string, title: string, by: string) =>
    request<PageCollection>(
      'GET',
      `${project(slug)}/collection?${new URLSearchParams({ title, by })}`,
    ),
  findPage: (slug: string, title: string) =>
    request<PageSummary | null>(
      'GET',
      `${project(slug)}/page-by-title?${new URLSearchParams({ title })}`,
    ),
  getPage: (slug: string, pageId: string) => request<PageSummary>('GET', page(slug, pageId)),
  createPage: (slug: string, title: string, kind: PageKind) =>
    request<PageSummary>('POST', `${project(slug)}/pages`, { title, kind }),
  renamePage: (slug: string, pageId: string, title: string) =>
    request<PageSummary>('PATCH', page(slug, pageId), { title }),
  changeKind: (slug: string, pageId: string, kind: PageKind) =>
    request<PageSummary>('PATCH', page(slug, pageId), { kind }),
  deletePage: (slug: string, pageId: string) => request<void>('DELETE', page(slug, pageId)),
  restorePage: (slug: string, pageId: string) =>
    request<PageSummary>('POST', `${page(slug, pageId)}/restore`),
  listDeletedPages: (slug: string) =>
    request<DeletedPage[]>('GET', `${project(slug)}/deleted-pages`),

  publishPage: (slug: string, pageId: string) =>
    request<PageSummary>('PUT', `${page(slug, pageId)}/publication`),
  unpublishPage: (slug: string, pageId: string) =>
    request<PageSummary>('DELETE', `${page(slug, pageId)}/publication`),
  getPublicationStop: (slug: string, pageId: string) =>
    request<PublicationStop | null>('GET', `${page(slug, pageId)}/publication-stop`),
  listPublishedPages: (slug: string) =>
    request<PageSummary[]>('GET', `${project(slug)}/published-pages`),
  readPublicPage: (publicId: string) =>
    request<PublicPage>('GET', `/public/pages/${encodeURIComponent(publicId)}`),

  suggestTitles: (slug: string, query: string, relation: string) =>
    request<string[]>(
      'GET',
      `${project(slug)}/titles?${new URLSearchParams({ q: query, relation })}`,
    ),
  /** 何も書いていないうちに見せる候補。その項目に使われているか、決めた型のページだけにする。 */
  suggestFitting: (slug: string, relation: string) =>
    request<string[]>(
      'GET',
      `${project(slug)}/titles?${new URLSearchParams({ relation, fitting: '' })}`,
    ),
  findClass: (slug: string, title: string) =>
    request<PageClass | null>('GET', `${project(slug)}/class?${new URLSearchParams({ title })}`),
  suggestProperties: (slug: string, query: string) =>
    request<string[]>('GET', `${project(slug)}/properties?${new URLSearchParams({ q: query })}`),
  existingTitles: (slug: string, titles: string[], from: string | null) =>
    request<string[]>('POST', `${project(slug)}/titles/existing`, { titles, from }),

  listReplies: (slug: string, pageId: string) =>
    request<Reply[]>('GET', `${page(slug, pageId)}/replies`),
  ask: (slug: string, pageId: string, question: string) =>
    request<Reply>('POST', `${page(slug, pageId)}/replies`, { question }),
  stopReply: (slug: string, pageId: string, replyId: string) =>
    request<void>('POST', `${page(slug, pageId)}/replies/${replyId}/stop`),
  requestRewrite: (slug: string, pageId: string, input: RewriteRequest) =>
    request<Rewrite>('POST', `${page(slug, pageId)}/rewrites`, input),
  getRewrite: (slug: string, pageId: string, id: string) =>
    request<Rewrite>('GET', `${page(slug, pageId)}/rewrites/${id}`),
  dropRewrite: (slug: string, pageId: string, id: string) =>
    request<void>('DELETE', `${page(slug, pageId)}/rewrites/${id}`),

  listChats: (slug: string) => request<ChatSummary[]>('GET', `${project(slug)}/chats`),
  getChat: (slug: string, id: string) => request<Chat>('GET', `${project(slug)}/chats/${id}`),
  /** IDがnullなら、新しい会話を始める。 */
  askInChat: (slug: string, question: string, id: string | null) =>
    request<Chat>('POST', `${project(slug)}/chats${id ? `/${id}` : ''}`, { question }),
  stopChat: (slug: string, id: string) =>
    request<void>('POST', `${project(slug)}/chats/${id}/stop`),
  deleteChat: (slug: string, id: string) => request<void>('DELETE', `${project(slug)}/chats/${id}`),

  listAgents: (slug: string) => request<string[]>('GET', `${project(slug)}/agents`),
  getAgent: (slug: string, pageId: string) => request<Agent>('GET', `${page(slug, pageId)}/agent`),
  getAgentCheck: (slug: string, pageId: string) =>
    request<AgentCheck | null>('GET', `${page(slug, pageId)}/agent/check`),
  checkAgent: (slug: string, pageId: string, input: { text: string } & AgentPermission) =>
    request<AgentCheck>('POST', `${page(slug, pageId)}/agent/check`, input),
  approveAgent: (
    slug: string,
    pageId: string,
    input: { text: string; timeZone: string } & AgentPermission,
  ) => request<void>('POST', `${page(slug, pageId)}/agent/approve`, input),
  stopAgent: (slug: string, pageId: string) =>
    request<void>('POST', `${page(slug, pageId)}/agent/stop`),
  runAgent: (slug: string, pageId: string) =>
    request<void>('POST', `${page(slug, pageId)}/agent/run`),
  undoRun: (slug: string, runId: string) =>
    request<UndoneRun>('POST', `${project(slug)}/runs/${runId}/undo`),
  listProvisional: (slug: string) =>
    request<PageSummary[]>('GET', `${project(slug)}/provisional-pages`),
  getOrigin: (slug: string, pageId: string) =>
    request<PageOrigin | null>('GET', `${page(slug, pageId)}/origin`),
  keepPage: (slug: string, pageId: string) =>
    request<PageSummary>('POST', `${page(slug, pageId)}/keep`),
  listSuggestions: (slug: string, pageId: string) =>
    request<LinkSuggestion[]>('GET', `${page(slug, pageId)}/suggestions`),
  decideSuggestion: (slug: string, pageId: string, id: string, accept: boolean) =>
    request<void>('POST', `${page(slug, pageId)}/suggestions/${id}`, { accept }),

  listVersions: (slug: string, pageId: string) =>
    request<PageVersion[]>('GET', `${page(slug, pageId)}/versions`),
  getVersion: (slug: string, pageId: string, versionId: string) =>
    request<PageVersionContent>('GET', `${page(slug, pageId)}/versions/${versionId}`),
  restoreVersion: (slug: string, pageId: string, versionId: string) =>
    request<void>('POST', `${page(slug, pageId)}/versions/${versionId}/restore`),

  getMarkdown: async (slug: string, pageId: string) =>
    (await send('GET', `${page(slug, pageId)}/markdown`)).text(),
  exportProject: async (slug: string) => (await send('GET', `${project(slug)}/export`)).blob(),
  importPages: (slug: string, pages: ImportPages['pages']) =>
    request<ImportResult>('POST', `${project(slug)}/import`, { pages }),
};
