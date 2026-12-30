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
  DeletedNote,
  ErrorBody,
  ErrorCode,
  ImportNotes,
  ImportResult,
  Invite,
  InvitePreview,
  LinkSuggestion,
  Me,
  Member,
  NoteClass,
  NoteCollection,
  NoteKind,
  NoteList,
  NoteOrigin,
  NoteSummary,
  NoteVersion,
  NoteVersionContent,
  PaymentPage,
  PeopleView,
  PersonUsage,
  ProfileUpdate,
  ProjectSummary,
  Publication,
  PublicationStop,
  PublicConfig,
  PublicNote,
  PublicNoteList,
  RelatedNotes,
  Reply,
  Rewrite,
  RewriteRequest,
  Role,
  SearchPage,
  UndoneRun,
  UsedCoupon,
  Withdrawal,
} from '@brainoid/contract';
import { getTerms } from './terms.ts';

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

export const offline = () =>
  new ApiError('offline', 'つながりません。通信の状態を確かめて、もう一度試してください');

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
    throw offline();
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
const note = (slug: string, noteId: string) => `${project(slug)}/notes/${noteId}`;

export const api = {
  config: () => request<PublicConfig>('GET', '/config'),
  openSession: () => request<Me>('POST', '/session'),
  agree: (version: string) => request<Me>('POST', '/session/agree', { version }),
  updateProfile: (profile: ProfileUpdate) => request<Me>('PUT', '/account/profile', profile),
  changeUsername: (username: string) => request<Me>('PATCH', '/account', { username }),
  previewWithdrawal: () => request<Withdrawal>('GET', '/account/withdrawal'),
  withdraw: () => request<void>('DELETE', '/account'),
  getAccountPlan: () => request<AccountPlan>('GET', '/account/plan'),
  startPayment: () => request<PaymentPage>('POST', '/account/payment/start'),
  openPayment: (to: 'all' | 'cancel') =>
    request<PaymentPage>('POST', '/account/payment/open', { to }),
  refreshPayment: () => request<AccountPlan>('POST', '/account/payment/refresh'),

  previewCoupon: (token: string) => request<CouponPreview>('POST', '/coupons/preview', { token }),
  applyCoupon: (token: string) =>
    request<UsedCoupon>('POST', '/coupons/apply', { token, agreedTerms: getTerms()?.version }),
  listCoupons: () => request<Coupon[]>('GET', '/admin/coupons'),
  createCoupon: (input: CreateCoupon) => request<CreatedCoupon>('POST', '/admin/coupons', input),
  revokeCoupon: (id: string) => request<void>('DELETE', `/admin/coupons/${id}`),

  findPeople: (view: PeopleView, query: string) =>
    request<PersonUsage[]>('POST', '/admin/people/find', { view, query }),
  stopPerson: (id: string, reason: string) =>
    request<void>('PUT', `/admin/people/${id}/stop`, { reason }),
  restorePerson: (id: string) => request<void>('DELETE', `/admin/people/${id}/stop`),

  findPublication: (url: { slug: string; title: string }) =>
    request<Publication>('GET', `/admin/publications?${new URLSearchParams(url)}`),
  stopPublication: (noteId: string, reason: string) =>
    request<Publication>('POST', `/admin/publications/${noteId}/stop`, { reason }),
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
  acceptInvite: (token: string) =>
    request<{ slug: string }>('POST', '/invites/accept', {
      token,
      agreedTerms: getTerms()?.version,
    }),

  listNotes: (slug: string, after: string | null) =>
    request<NoteList>(
      'GET',
      `${project(slug)}/notes?${new URLSearchParams({ after: after ?? '' })}`,
    ),
  search: (slug: string, query: string, skip: number) =>
    request<SearchPage>(
      'GET',
      `${project(slug)}/search?${new URLSearchParams({ q: query, skip: String(skip) })}`,
    ),
  getRelated: (slug: string, title: string, isAll: boolean) =>
    request<RelatedNotes>(
      'GET',
      `${project(slug)}/related?${new URLSearchParams({ title, all: isAll ? '1' : '' })}`,
    ),
  getCollection: (slug: string, title: string, by: string) =>
    request<NoteCollection>(
      'GET',
      `${project(slug)}/collection?${new URLSearchParams({ title, by })}`,
    ),
  findNote: (slug: string, title: string) =>
    request<NoteSummary | null>(
      'GET',
      `${project(slug)}/note-by-title?${new URLSearchParams({ title })}`,
    ),
  getNote: (slug: string, noteId: string) => request<NoteSummary>('GET', note(slug, noteId)),
  createNote: (slug: string, title: string, kind: NoteKind) =>
    request<NoteSummary>('POST', `${project(slug)}/notes`, { title, kind }),
  renameNote: (slug: string, noteId: string, title: string) =>
    request<NoteSummary>('PATCH', note(slug, noteId), { title }),
  changeKind: (slug: string, noteId: string, kind: NoteKind) =>
    request<NoteSummary>('PATCH', note(slug, noteId), { kind }),
  deleteNote: (slug: string, noteId: string) => request<void>('DELETE', note(slug, noteId)),
  restoreNote: (slug: string, noteId: string) =>
    request<NoteSummary>('POST', `${note(slug, noteId)}/restore`),
  listDeletedNotes: (slug: string) =>
    request<DeletedNote[]>('GET', `${project(slug)}/deleted-notes`),

  publishNote: (slug: string, noteId: string) =>
    request<NoteSummary>('PUT', `${note(slug, noteId)}/publication`),
  unpublishNote: (slug: string, noteId: string) =>
    request<NoteSummary>('DELETE', `${note(slug, noteId)}/publication`),
  getPublicationStop: (slug: string, noteId: string) =>
    request<PublicationStop | null>('GET', `${note(slug, noteId)}/publication-stop`),
  listPublishedNotes: (slug: string) =>
    request<NoteSummary[]>('GET', `${project(slug)}/published-notes`),
  readPublicNote: (slug: string, title: string) =>
    request<PublicNote>(
      'GET',
      `/public${project(slug)}/note-by-title?${new URLSearchParams({ title })}`,
    ),
  listPublicNotes: (slug: string, skip: number) =>
    request<PublicNoteList>('GET', `/public${project(slug)}/notes?skip=${skip}`),

  suggestTitles: (slug: string, query: string, relation: string) =>
    request<string[]>(
      'GET',
      `${project(slug)}/titles?${new URLSearchParams({ q: query, relation })}`,
    ),
  /** 何も書いていないうちに見せる候補。その項目に使われているか、決めた型のノートだけにする。 */
  suggestFitting: (slug: string, relation: string) =>
    request<string[]>(
      'GET',
      `${project(slug)}/titles?${new URLSearchParams({ relation, fitting: '' })}`,
    ),
  findClass: (slug: string, title: string) =>
    request<NoteClass | null>('GET', `${project(slug)}/class?${new URLSearchParams({ title })}`),
  /** 用意してあるクラスのうち、このプロジェクトにまだないものの名前。 */
  listPresetClasses: (slug: string) => request<string[]>('GET', `${project(slug)}/preset-classes`),
  addPresetClass: (slug: string, title: string) =>
    request<NoteClass | null>('POST', `${project(slug)}/preset-classes`, { title }),
  suggestProperties: (slug: string, query: string) =>
    request<string[]>('GET', `${project(slug)}/properties?${new URLSearchParams({ q: query })}`),
  existingTitles: (slug: string, titles: string[], from: string | null) =>
    request<string[]>('POST', `${project(slug)}/titles/existing`, { titles, from }),

  listReplies: (slug: string, noteId: string) =>
    request<Reply[]>('GET', `${note(slug, noteId)}/replies`),
  ask: (slug: string, noteId: string, question: string) =>
    request<Reply>('POST', `${note(slug, noteId)}/replies`, { question }),
  stopReply: (slug: string, noteId: string, replyId: string) =>
    request<void>('POST', `${note(slug, noteId)}/replies/${replyId}/stop`),
  requestRewrite: (slug: string, noteId: string, input: RewriteRequest) =>
    request<Rewrite>('POST', `${note(slug, noteId)}/rewrites`, input),
  getRewrite: (slug: string, noteId: string, id: string) =>
    request<Rewrite>('GET', `${note(slug, noteId)}/rewrites/${id}`),
  dropRewrite: (slug: string, noteId: string, id: string) =>
    request<void>('DELETE', `${note(slug, noteId)}/rewrites/${id}`),

  listChats: (slug: string) => request<ChatSummary[]>('GET', `${project(slug)}/chats`),
  getChat: (slug: string, id: string) => request<Chat>('GET', `${project(slug)}/chats/${id}`),
  /** IDがnullなら、新しい会話を始める。 */
  askInChat: (slug: string, question: string, id: string | null) =>
    request<Chat>('POST', `${project(slug)}/chats${id ? `/${id}` : ''}`, { question }),
  stopChat: (slug: string, id: string) =>
    request<void>('POST', `${project(slug)}/chats/${id}/stop`),
  deleteChat: (slug: string, id: string) => request<void>('DELETE', `${project(slug)}/chats/${id}`),

  listAgents: (slug: string) => request<string[]>('GET', `${project(slug)}/agents`),
  getAgent: (slug: string, noteId: string) => request<Agent>('GET', `${note(slug, noteId)}/agent`),
  getAgentCheck: (slug: string, noteId: string) =>
    request<AgentCheck | null>('GET', `${note(slug, noteId)}/agent/check`),
  checkAgent: (slug: string, noteId: string, input: { text: string } & AgentPermission) =>
    request<AgentCheck>('POST', `${note(slug, noteId)}/agent/check`, input),
  approveAgent: (
    slug: string,
    noteId: string,
    input: { text: string; timeZone: string } & AgentPermission,
  ) => request<void>('POST', `${note(slug, noteId)}/agent/approve`, input),
  stopAgent: (slug: string, noteId: string) =>
    request<void>('POST', `${note(slug, noteId)}/agent/stop`),
  runAgent: (slug: string, noteId: string) =>
    request<void>('POST', `${note(slug, noteId)}/agent/run`),
  undoRun: (slug: string, runId: string) =>
    request<UndoneRun>('POST', `${project(slug)}/runs/${runId}/undo`),
  listProvisional: (slug: string) =>
    request<NoteSummary[]>('GET', `${project(slug)}/provisional-notes`),
  getOrigin: (slug: string, noteId: string) =>
    request<NoteOrigin>('GET', `${note(slug, noteId)}/origin`),
  keepNote: (slug: string, noteId: string) =>
    request<NoteSummary>('POST', `${note(slug, noteId)}/keep`),
  listSuggestions: (slug: string, noteId: string) =>
    request<LinkSuggestion[]>('GET', `${note(slug, noteId)}/suggestions`),
  decideSuggestion: (slug: string, noteId: string, id: string, accept: boolean) =>
    request<void>('POST', `${note(slug, noteId)}/suggestions/${id}`, { accept }),

  listVersions: (slug: string, noteId: string) =>
    request<NoteVersion[]>('GET', `${note(slug, noteId)}/versions`),
  getVersion: (slug: string, noteId: string, versionId: string) =>
    request<NoteVersionContent>('GET', `${note(slug, noteId)}/versions/${versionId}`),
  restoreVersion: (slug: string, noteId: string, versionId: string) =>
    request<void>('POST', `${note(slug, noteId)}/versions/${versionId}/restore`),

  getMarkdown: async (slug: string, noteId: string) =>
    (await send('GET', `${note(slug, noteId)}/markdown`)).text(),
  exportProject: async (slug: string) => (await send('GET', `${project(slug)}/export`)).blob(),
  importNotes: (slug: string, notes: ImportNotes['notes']) =>
    request<ImportResult>('POST', `${project(slug)}/import`, { notes }),
};
