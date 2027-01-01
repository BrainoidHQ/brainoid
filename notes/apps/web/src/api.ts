import {
  type LoginDevice,
  type LoginState,
  PERSON_HEADER,
  type SignInServices,
  type SyncTicket,
} from '@brainoid/account/contract';
import type {
  Agent,
  AgentCheck,
  AgentPermission,
  Chat,
  ChatSummary,
  CreatedInvite,
  DeletedNote,
  ErrorBody,
  ErrorCode,
  ImageView,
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
  PeopleView,
  PersonUsage,
  ProfileUpdate,
  ProjectSummary,
  Publication,
  PublicationStop,
  PublicConfig,
  PublicNote,
  PublicNoteList,
  Recording,
  RecordingAllowance,
  RelatedNotes,
  Reply,
  Rewrite,
  RewriteRequest,
  Role,
  SavedPage,
  SavePage,
  SearchPage,
  StartedImage,
  StartedRecording,
  StartImage,
  StartRecording,
  StorageUse,
  StoredFileDetail,
  StoredFileList,
  TaskList,
  TickTask,
  TidiedField,
  Transcript,
  UndoneRun,
  Withdrawal,
} from '@brainoid/contract';
import { getTerms } from './terms.ts';

/** 画面にそのまま出せる失敗。messageが空なら、伝えることはない。 */
export class Explained extends Error {}

/** サーバーが断ったか、つながらなかった。messageはサーバーが書いた文章か、通信の失敗。 */
export class ApiError extends Explained {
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

/** 続けて多くのことをして、少し待つように言われたら、待って送り直す。 */
export async function patiently<T>(call: () => Promise<T>): Promise<T> {
  for (let times = 0; ; times++) {
    try {
      return await call();
    } catch (error) {
      if (times >= WAIT_TIMES || !isBriefWait(error, WAIT_MAX_MS)) throw error;
      const wait = Math.max(error.retryAfterMs, 1_000);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}
const WAIT_MAX_MS = 60_000;
const WAIT_TIMES = 20;

/** この画面を使っている人。cookieが別の人のものに替わっていたら、サーバーが断る。 */
let speaker: string | null = null;
export function speakAs(uid: string | null): void {
  speaker = uid;
}
let signedOut = () => {};
/** ログインが切れているか、別の人に替わっているとわかったときに呼ぶ。 */
export function onSignedOut(notify: () => void): void {
  signedOut = notify;
}

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const response = await fetch(`/api${path}`, {
    method,
    headers: {
      ...(speaker ? { [PERSON_HEADER]: speaker } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    // 消す、閉じる、を押した直後に、ほかの製品の画面へ移っても、最後まで届ける。
    keepalive: method === 'DELETE',
  }).catch(() => {
    throw offline();
  });
  if (response.ok) return response;
  const json: unknown = await response.json().catch(() => null);
  const error = (json as ErrorBody | null)?.error;
  if (error?.code === 'unauthenticated') signedOut();
  throw new ApiError(
    error?.code ?? 'internal',
    error?.message ?? 'サーバーが応答しません。少し待ってから、もう一度試してください',
    Number(response.headers.get('Retry-After') ?? 0) * 1000,
  );
}

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await send(method, path, body);
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

export interface TaskQuery {
  /** この日付のものだけ。 */
  on?: string | undefined;
  /** この日付までの、過ぎたものも含めたもの。 */
  until?: string | undefined;
  /** 一覧を下に出しているノート。本文に見えている行は、重ねて出さない。 */
  from?: string | undefined;
  isAll: boolean;
}

const project = (slug: string) => `/projects/${encodeURIComponent(slug)}`;
const note = (slug: string, noteId: string) => `${project(slug)}/notes/${noteId}`;

export const api = {
  config: () => request<PublicConfig>('GET', '/config'),

  getLogin: () => request<LoginState>('GET', '/login'),
  signOut: () => request<void>('DELETE', '/login'),
  getSyncTicket: () => request<SyncTicket>('POST', '/sync/ticket'),
  // ここから3つと、端末の一覧は、Accountにだけある。tokenは、サービスでログインした証拠。
  getSignInServices: () => request<SignInServices>('GET', '/login/services'),
  signIn: (token: string) => request<void>('POST', '/login', { token }),
  signInAgain: (token: string) => request<void>('POST', '/login/again', { token }),
  listDevices: () => request<LoginDevice[]>('GET', '/login/devices'),
  signOutDevice: (id: string) => request<void>('DELETE', `/login/devices/${id}`),
  signOutOthers: () => request<void>('DELETE', '/login/devices'),

  openSession: () => request<Me>('POST', '/session'),
  agree: (version: string) => request<Me>('POST', '/session/agree', { version }),
  updateProfile: (profile: ProfileUpdate) => request<Me>('PUT', '/account/profile', profile),
  changeUsername: (username: string) => request<Me>('PATCH', '/account', { username }),
  previewWithdrawal: () => request<Withdrawal>('GET', '/account/withdrawal'),
  withdraw: () => request<void>('DELETE', '/account'),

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
  updateProject: (
    slug: string,
    changes: { name?: string; slug?: string; ai?: boolean; tidies?: boolean },
  ) => request<ProjectSummary>('PATCH', project(slug), changes),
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
  listTasks: (slug: string, { on, until, from, isAll }: TaskQuery) =>
    request<TaskList>(
      'GET',
      `${project(slug)}/tasks?${new URLSearchParams({
        ...(on && { on }),
        ...(until && { until }),
        ...(from && { from }),
        ...(isAll && { all: '1' }),
      })}`,
    ),
  tickTask: (slug: string, ticked: TickTask) =>
    request<void>('POST', `${project(slug)}/tasks/tick`, ticked),
  /** このURLのページを、もう保存してあるノート。なければnull。 */
  findPage: (slug: string, url: string) =>
    request<NoteSummary | null>('GET', `${project(slug)}/pages?${new URLSearchParams({ url })}`),
  savePage: (slug: string, page: SavePage) =>
    request<SavedPage>('POST', `${project(slug)}/pages`, page),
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

  /** いまの残りで、あと何秒の録音から議事録を作れるか。 */
  getRecordingAllowance: (slug: string) =>
    request<RecordingAllowance>('GET', `${project(slug)}/recording-allowance`),
  listRecordings: (slug: string, noteId: string) =>
    request<Recording[]>('GET', `${note(slug, noteId)}/recordings`),
  startRecording: (slug: string, noteId: string, input: StartRecording) =>
    request<StartedRecording>('POST', `${note(slug, noteId)}/recordings`, input),
  requestMinutes: (slug: string, noteId: string, id: string) =>
    request<Recording>('POST', `${note(slug, noteId)}/recordings/${id}/minutes`),
  stopMinutes: (slug: string, noteId: string, id: string) =>
    request<void>('POST', `${note(slug, noteId)}/recordings/${id}/stop`),
  getTranscript: (slug: string, noteId: string, id: string) =>
    request<Transcript>('GET', `${note(slug, noteId)}/recordings/${id}/transcript`),
  getAudio: (slug: string, noteId: string, id: string) =>
    request<{ url: string }>('GET', `${note(slug, noteId)}/recordings/${id}/audio`),
  /** answerがnullなら、決めないまま、聞くのをやめてもらう。 */
  answerQuestion: (
    slug: string,
    noteId: string,
    id: string,
    questionId: string,
    answer: string | null,
  ) =>
    request<void>('POST', `${note(slug, noteId)}/recordings/${id}/questions/${questionId}`, {
      answer,
    }),
  nameSpeaker: (slug: string, noteId: string, id: string, speaker: number, name: string) =>
    request<void>('PUT', `${note(slug, noteId)}/recordings/${id}/speakers/${speaker}`, { name }),
  eraseRecording: (slug: string, noteId: string, id: string, only: 'audio' | 'all') =>
    request<void>('DELETE', `${note(slug, noteId)}/recordings/${id}?only=${only}`),

  startImage: (slug: string, input: StartImage) =>
    request<StartedImage>('POST', `${project(slug)}/images`, input),
  finishImage: (slug: string, id: string) =>
    request<void>('POST', `${project(slug)}/images/${id}/finish`),
  viewImages: (slug: string, ids: string[]) =>
    request<ImageView[]>('POST', `${project(slug)}/images/view`, { ids }),
  /** 自分の枠を使っているファイル。 */
  listFiles: (place: 'kept' | 'trash', after: string | null) =>
    request<StoredFileList>(
      'GET',
      `/files?${new URLSearchParams({ in: place, after: after ?? '' })}`,
    ),
  getFile: (id: string) => request<StoredFileDetail>('GET', `/files/${id}`),
  trashFile: (id: string) => request<void>('PUT', `/files/${id}/trash`),
  restoreFile: (id: string) => request<void>('DELETE', `/files/${id}/trash`),
  emptyTrash: () => request<void>('DELETE', '/files/trash'),
  getStorageUse: () => request<StorageUse>('GET', '/files/use'),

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

  listTidied: (slug: string, noteId: string) =>
    request<TidiedField[]>('GET', `${note(slug, noteId)}/tidied`),
  confirmTidied: (slug: string, noteId: string, name: string) =>
    request<void>('POST', `${note(slug, noteId)}/tidied/confirm`, { name }),
  undoTidied: (slug: string, noteId: string) =>
    request<void>('POST', `${note(slug, noteId)}/tidied/undo`),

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
