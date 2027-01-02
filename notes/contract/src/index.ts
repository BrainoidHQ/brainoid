import { nameKey } from '@brainoid/shared-contract';
import { z } from 'zod';
import { PRESET_CLASSES } from './preset-classes.ts';
import { isTimeZone } from './schedule.ts';

/** APIと画面が共有する約束。ここを変えると両方の型検査に効く。どの製品でも同じものは shared/contract にある。 */
export const ROLES = ['owner', 'member'] as const;
export type Role = (typeof ROLES)[number];

/** 削除したプロジェクトを元に戻せる日数。過ぎると完全に消える。 */
export const PROJECT_RETENTION_DAYS = 30;
/** 1つのプロジェクトが持てる、URLの名前の数。前の名前も持ち続けるので、ひとり占めを防ぐ。 */
export const PROJECT_SLUGS_MAX = 10;
/** 招待リンクが使える日数。 */
export const INVITE_VALID_DAYS = 7;

export const projectNameSchema = z
  .string()
  .trim()
  .min(1, 'プロジェクト名を入力してください')
  .max(60, 'プロジェクト名は60文字までです');

/** URLの `/projects/` の後ろに入る名前。ほかの画面のURLとはぶつからないので、使えない言葉はない。 */
export const slugSchema = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/,
    'URL用の名前は、半角の英小文字、数字、ハイフンで3〜32文字にしてください',
  );

export const createProjectSchema = z.strictObject({ name: projectNameSchema });
export const updateProjectSchema = z
  .strictObject({
    name: projectNameSchema.optional(),
    slug: slugSchema.optional(),
    /** このプロジェクトで、AIに聞けるようにするか。オフなら、外部のAIからも読めない。 */
    ai: z.boolean().optional(),
    /** 所有者でない参加者も、外部のAIにつないでよいか。 */
    membersConnect: z.boolean().optional(),
    /** 書いたノートを、AIが自動で整えるか。オンにした人の分から、費用を引く。 */
    tidies: z.boolean().optional(),
  })
  .refine(
    (value) => Object.values(value).some((change) => change !== undefined),
    '変更する内容がありません',
  );
export const updateMemberSchema = z.strictObject({ role: z.enum(ROLES) });
export interface ProjectSummary {
  id: string;
  /** 今のURLの名前。前の名前で開いたときも、今の名前が入る。 */
  slug: string;
  name: string;
  role: Role;
  memberCount: number;
  /** AIに聞けるようにしているか。所有者が切り替える。 */
  ai: boolean;
  /** 所有者でない参加者も、外部のAIにつないでよいか。 */
  membersConnect: boolean;
  /** 書いたノートをAIが自動で整えるなら、費用を引かれる所有者。オフならnull。 */
  tidyBy: string | null;
  /** 削除済みなら、完全に消える日時。 */
  purgeAt: string | null;
}

export interface Member {
  userId: string;
  displayName: string;
  /** 所有者と本人にだけ見せる。それ以外の人には、いつもnull。確かめられたものがない人もnull。 */
  email: string | null;
  photoUrl: string | null;
  /** 新しい順。前に使っていた名前でも、書き終えた本文のアイコンやメンションが出るように残す。 */
  usernames: string[];
  role: Role;
  joinedAt: string;
}

/** プロジェクトのノートを読める、外部のアプリ。だれが何につないでいるかを、参加者みんなに見せる。 */
export interface ProjectConnection {
  id: string;
  /** つないだ人。 */
  userId: string;
  displayName: string;
  /** アプリの名前と、戻る場所。本人のパソコンの中なら、hostはnull。 */
  appName: string;
  host: string | null;
  seenAt: string;
}

export interface Invite {
  id: string;
  createdByName: string;
  createdAt: string;
  expiresAt: string;
  useCount: number;
}

/** 招待を作った直後にだけ返る。tokenはサーバーにも残らない。 */
export interface CreatedInvite extends Invite {
  token: string;
}

export interface InvitePreview {
  projectName: string;
  invitedByName: string;
  expiresAt: string;
}

// ---- ノート ----

export const NOTE_TITLE_MAX = 200;

/** 同じノートを指すかどうかの基準。 */
export const noteKey = nameKey;

/** `[[名前.icon]]` は、その人の顔になる。 */
export const ICON_SUFFIX = '.icon';

/**
 * ノートのタイトル。`[[タイトル]]` と書いて、そのノートへリンクできるものだけを使える。
 * 改行と[ ]は、リンクの中に書けない。`[[/…]]` はほかのプロジェクトへのリンク、`[[….icon]]` は人の顔になる。
 */
export const noteTitleSchema = z
  .string()
  .transform((title) => title.replace(/\s+/gu, ' ').trim())
  .pipe(
    z
      .string()
      .min(1, 'タイトルを入力してください')
      .max(NOTE_TITLE_MAX, `タイトルは${NOTE_TITLE_MAX}文字までです`)
      .regex(/^[^[\]]*$/, 'タイトルに [ と ] は使えません')
      .refine(
        (title) => !title.startsWith('/'),
        'タイトルを「/」で始めることはできません。ほかのプロジェクトへのリンクと区別できなくなるためです',
      )
      .refine(
        (title) => title === ICON_SUFFIX || !title.endsWith(ICON_SUFFIX),
        `タイトルを「${ICON_SUFFIX}」で終えることはできません。ユーザーのアイコンと区別できなくなるためです`,
      )
      .refine((title) => !/^\.{1,2}$/.test(title), 'このタイトルは使えません'),
  );

/**
 * ノートの種類。そのノートが何をするか。何について書いたノートか（型）とは別のこと。
 * - note：ただのノート
 * - agent：書いた指示のとおりに働く。動かすには、所有者の承認が要る
 * - class：型に「本」を選んだノートに、どんなプロパティを書くかを決める
 */
export const NOTE_KINDS = ['note', 'agent', 'class'] as const;
export type NoteKind = (typeof NOTE_KINDS)[number];
export const NOTE_KIND_NAMES: Record<NoteKind, string> = {
  note: 'ノート',
  agent: 'エージェント',
  class: 'クラス',
};
const noteKindSchema = z.enum(NOTE_KINDS);

export const createNoteSchema = z.strictObject({
  title: noteTitleSchema,
  kind: noteKindSchema.default('note'),
});
export const updateNoteSchema = z
  .strictObject({ title: noteTitleSchema.optional(), kind: noteKindSchema.optional() })
  .refine(
    ({ title, kind }) => title !== undefined || kind !== undefined,
    '変更する内容がありません',
  );

// ---- 型とプロパティ ----

/** 型のつながりに付ける名前。 */
export const TYPE_NAME = '型';
/** ノートの型を表す名前。プロパティの名前には使えない。 */
export const TYPE_RELATIONS: readonly string[] = ['type', TYPE_NAME];
export const isTypeRelation = (name: string) => TYPE_RELATIONS.includes(noteKey(name));

/** プロパティの値1つの長さ。これより長いものは、本文に書いてもらう。 */
export const PROPERTY_VALUE_MAX = 300;
/** 画像か、URLだけの値の長さ。日本語の名前は、URLにすると長くなる。 */
export const PROPERTY_URL_MAX = 2_000;
const propertyValueSchema = z
  .string()
  .max(PROPERTY_URL_MAX)
  .refine((value) => value.length <= PROPERTY_VALUE_MAX || /^(?:!\[|https?:\/\/)/.test(value));
export const PROPERTIES_MAX = 100;
export const PROPERTY_VALUES_MAX = 100;

export interface NoteProperty {
  name: string;
  /** リンクは「[[宮沢賢治]]」のように、書いたままの文字で持つ。まだ書いていなければ空。 */
  values: string[];
}

/** タイトルの下の欄。型は1つ、同じ名前のプロパティも1つしかない。 */
export interface NoteFacts {
  type: string | null;
  properties: NoteProperty[];
}
export const NO_FACTS: NoteFacts = { type: null, properties: [] };

/** クラスのノートの「著者」の欄。このノートの著者ではなく、型に選んだノートに書く欄を決める。 */
export interface PropertyDefinition {
  name: string;
  /** 何を書くか。「[[人物]]」や「日付」のような、書いたままの文字。決めていなければ空。 */
  value: string;
  /** 値がノートへのリンクなら、そのノートの名前。 */
  target: string | null;
}

export interface NoteClass {
  title: string;
  properties: PropertyDefinition[];
}

export const findPresetClass = (title: string) =>
  PRESET_CLASSES.find((preset) => noteKey(preset.title) === noteKey(title));
export const addPresetClassSchema = z.strictObject({ title: noteTitleSchema });

// ---- Webのページの保存 ----

/** 保存したページのノートに付ける型。最初から用意してあるクラスの1つ。 */
export const PAGE_CLASS = 'Web記事';
/** そのノートの、ページのURLが入る欄。 */
export const PAGE_URL = 'URL';
/** 保存するときに添える「ひとこと」の長さ。 */
export const MEMO_MAX = 2_000;

export const savePageSchema = z.strictObject({
  url: z.string().max(10_000, 'URLが長すぎます'),
  /** ページの題名のまま。ノートのタイトルに使えない文字は、保存するときに直す。 */
  title: z.string().max(10_000, 'タイトルが長すぎます'),
  memo: z.string().trim().max(MEMO_MAX, `ひとことは${MEMO_MAX}文字までです`),
});
export type SavePage = z.infer<typeof savePageSchema>;

export interface SavedPage {
  note: NoteSummary;
  /** 同じURLのノートがあって、そこへ「ひとこと」を足したのなら、false。 */
  isNew: boolean;
}

/** 開いても何もないリンクを見分ける。ノートがなくても、ほかのノートから指されていれば、一覧が出る。 */
export const existingTitlesSchema = z.strictObject({
  titles: z.array(z.string().max(NOTE_TITLE_MAX * 2)).max(500),
  /** リンクを書いているノート。自分が指しているだけでは、何かあることにならない。 */
  from: z.uuid().nullable(),
});

export const IMPORT_BATCH_MAX = 100;
/** 取り込む1つのノートの文字数。これより長いと、同期サーバーが受け持てる大きさ（MAX_NOTE_BYTES）を超える。 */
export const IMPORT_NOTE_MAX = 300_000;
export const importSchema = z.strictObject({
  notes: z
    .array(
      z.strictObject({
        title: noteTitleSchema,
        markdown: z.string().max(IMPORT_NOTE_MAX, '長すぎるノートがあります'),
        kind: noteKindSchema.optional(),
        facts: z
          .strictObject({
            type: noteTitleSchema.nullable(),
            properties: z
              .array(
                z.strictObject({
                  name: z.string(),
                  values: z.array(propertyValueSchema).max(PROPERTY_VALUES_MAX),
                }),
              )
              .max(PROPERTIES_MAX),
          })
          .optional(),
        createdAt: z.iso.datetime().optional(),
        updatedAt: z.iso.datetime().optional(),
      }),
    )
    .min(1)
    .max(IMPORT_BATCH_MAX),
});
export type ImportNotes = z.input<typeof importSchema>;

export interface ImportResult {
  created: number;
  /** すでに同じタイトルのノートがあったので、手を付けなかったもの。 */
  skipped: string[];
  /** 長すぎて、入れられなかったもの。 */
  tooLong: string[];
}

export interface NoteSummary {
  id: string;
  title: string;
  kind: NoteKind;
  excerpt: string;
  updatedAt: string;
  /** エージェントが書いて、まだだれも触っていない「仮」のノート。 */
  isProvisional: boolean;
  /** 一般公開している。ログインしていない人も、同じURLで読める。 */
  isPublic: boolean;
  /** 運営する人が一般公開を止めている。所有者も、公開し直せない。 */
  isPublicationStopped: boolean;
}

/** 公開中のノートがあるプロジェクトの、ログインしていない人にも見せる分。slugは、今の名前。 */
export interface PublicProject {
  slug: string;
  name: string;
}

/** 一般公開したノートを、ログインしていない人に見せる分。これ以外は、何も渡さない。 */
export interface PublicNote {
  project: PublicProject;
  /** 今のタイトル。前のタイトルのURLで開いたときは、URLと違う。 */
  title: string;
  facts: NoteFacts;
  markdown: string;
  /** このノートからのリンクのうち、行き先も一般公開しているもののタイトル。ほかのリンクは、ただの文字として見せる。 */
  links: string[];
}

/** プロジェクトの公開中のノートの一覧。公開したのが新しい順。 */
export interface PublicNoteList {
  project: PublicProject;
  notes: PublicListedNote[];
  /** 続きがあれば、次に飛ばす数。 */
  next: number | null;
}
export interface PublicListedNote {
  title: string;
  excerpt: string;
  /** カバー画像のURL。なければnull。 */
  cover: string | null;
}

/** 運営する人が、ノートの一般公開を止めた記録。ノートが消えても残る。 */
export interface PublicationStop {
  id: string;
  /** 止めたときの、ノートのURL。ノートが完全に消えると、わからなくなる。 */
  url: { slug: string; title: string } | null;
  reason: string;
  stoppedAt: string;
  /** 止めるのをやめた日時。まだ止めていればnull。 */
  liftedAt: string | null;
}

/** 運営する人に見せる、一般公開しているか、公開を止めているノート。非公開のノートは、あるかどうかも見せない。 */
export interface Publication {
  noteId: string;
  /** いま公開しているノートの、今のURL。公開を止めていればnull。 */
  url: { slug: string; title: string } | null;
  /** 意見を聞く相手。 */
  owners: { displayName: string; email: string | null }[];
  stop: PublicationStop | null;
}

export interface ListedNote extends NoteSummary {
  /** カバー画像のURL。なければnull。 */
  cover: string | null;
}

export interface NoteList {
  notes: ListedNote[];
  /** 続きがあれば、次に渡す値。 */
  next: string | null;
  /** エージェントが書いた、仮のノートの数。この一覧には入らない。 */
  provisional: number;
}

// ---- AI ----

/** 返事をもらう行。メンションの印で指すので、行が動いても見失わない。 */
export const askSchema = z.strictObject({ question: z.string().min(1).max(64) });

export const REPLY_STATUSES = ['waiting', 'writing', 'done', 'stopped', 'failed'] as const;
export type ReplyStatus = (typeof REPLY_STATUSES)[number];
export const isActiveReply = ({ status }: { status: ReplyStatus }) =>
  status === 'waiting' || status === 'writing';

/** 返事が最後まで届かなかった理由。 */
export const REPLY_PROBLEMS = [
  /** 混み合っている。少し待てば通る。 */
  'busy',
  /** AIの設定が足りないか、AIのサービスが止まっている。 */
  'unavailable',
  'refused',
  'too_long',
  /** サーバーが途中で止まった。 */
  'interrupted',
  /** 費用の上限に達していたので、働かなかった。 */
  'limit',
] as const;
export type ReplyProblem = (typeof REPLY_PROBLEMS)[number];

export interface Reply {
  id: string;
  question: string;
  /** 頼まれたエージェントのノートのタイトル。AIの返事ならnull。 */
  agent: string | null;
  status: ReplyStatus;
  problem: ReplyProblem | null;
  /** 返事のために読んだ、ほかのノート。 */
  reads: { id: string; title: string }[];
  /** 見ている人の残高から引いた額（円）。ほかの人が払ったか、引いていなければnull。 */
  yen: number | null;
}

/** 1回に直してもらえる長さ。長いと、変更案を人が確かめられない。 */
export const REWRITE_TEXT_MAX = 4_000;
export const REWRITE_REQUEST_MAX = 500;

/** 選んだ文章を、どう直すか。 */
export const rewriteOrderSchema = z.discriminatedUnion('action', [
  /** 意味を変えずに、わかりやすく書き直す。 */
  z.strictObject({ action: z.literal('clarify') }),
  z.strictObject({ action: z.literal('summarize') }),
  z.strictObject({ action: z.literal('translate'), to: z.enum(['ja', 'en']) }),
  /** 自分の言葉で頼む。 */
  z.strictObject({
    action: z.literal('custom'),
    request: z.string().trim().min(1, '変更内容を入力してください').max(REWRITE_REQUEST_MAX),
  }),
]);
export type RewriteOrder = z.infer<typeof rewriteOrderSchema>;

export const requestRewriteSchema = z.strictObject({
  order: rewriteOrderSchema,
  text: z
    .string()
    .max(REWRITE_TEXT_MAX, '選択した文章が長すぎます。短く分けて選択してください')
    .refine((text) => text.trim() !== '', '変更する文章を選択してください'),
  /** 1行の途中だけを選んだか。直した文章も、1行につなげて入れることになる。 */
  isPart: z.boolean(),
});
export type RewriteRequest = z.infer<typeof requestRewriteSchema>;

/** AIが直した文章の案。頼んだ人にだけ見え、その人が選ぶまで、本文は変わらない。 */
export interface Rewrite {
  id: string;
  status: ReplyStatus;
  problem: ReplyProblem | null;
  /** ここまでに届いた文章。書き終わるまでは、本文に入れない。 */
  text: string;
}

// ---- AIチャット ----

export const CHAT_QUESTION_MAX = 2_000;
/** 1つの会話で聞ける数。長い会話は、前のほうがAIに届かなくなる。 */
export const CHAT_TURNS_MAX = 100;

export const chatQuestionSchema = z.strictObject({
  question: z
    .string()
    .trim()
    .min(1, '質問を入力してください')
    .max(CHAT_QUESTION_MAX, `質問は${CHAT_QUESTION_MAX}文字までです`),
});

/** プロジェクトのノート全体について、AIと話した記録。話した本人にだけ見える。 */
export interface ChatSummary {
  id: string;
  /** 最初の質問の、はじめの部分。 */
  title: string;
  updatedAt: string;
}

export interface ChatTurn {
  id: string;
  question: string;
  /** 答え。書いている途中なら、ここまでに届いた分。 */
  answer: string;
  status: ReplyStatus;
  problem: ReplyProblem | null;
  /** 答えるために読んだノートのうち、いまもあるもの。 */
  reads: { id: string; title: string }[];
}

export interface Chat extends ChatSummary {
  turns: ChatTurn[];
}

// ---- エージェント ----

/** 種類がエージェントのノートで、いつ働くかを書くプロパティ。 */
export const WHEN_RELATIONS: readonly string[] = ['いつ', 'when'];
/** 1回に作れるノートの数。 */
export const AGENT_NOTES_MAX = 10;

export type AgentStatus =
  /** まだ1度も承認されていない。 */
  | 'new'
  | 'active'
  /** 承認したあとに、指示の文章が変わった。 */
  | 'changed'
  /** 承認した人が、もう所有者ではない。 */
  | 'orphaned'
  /** 所有者が止めた。 */
  | 'stopped';

/** エージェントのきっかけになった、ノートの変化。 */
export type NoteChange =
  { event: 'edited' } | { event: 'changed'; property: string; before: string[]; after: string[] };

export interface AgentRun {
  id: string;
  /** メンションで頼まれたなら、そのノート。もうなければnull。 */
  askedIn: { id: string; title: string } | null;
  /** ノートに起きたことで働いたなら、そのノート。もうなければnull。 */
  triggeredBy: { id: string; title: string } | null;
  /** そのノートに起きたこと。ノートが追加されたのならnull。 */
  change: NoteChange | null;
  startedAt: string;
  status: ReplyStatus;
  problem: ReplyProblem | null;
  /** 何をしたか、しなかったかの、AIによる一言。 */
  summary: string;
  /** 作ったノートのうち、いまもあるもの。 */
  notes: { id: string; title: string; isProvisional: boolean }[];
  /** 値を入れた、空だったプロパティの名前。 */
  filled: string[];
  /** つながりを提案し、まだ人が決めていないノート。 */
  suggested: { id: string; title: string }[];
  isUndone: boolean;
}

export interface Agent {
  status: AgentStatus;
  /** 前に承認した指示。変わったときに、見比べるため。 */
  approvedText: string | null;
  webSearch: boolean;
  /** きっかけになったノートと、頼まれたノートの、空のプロパティに値を入れてよいか。まだ承認されていなければnull。 */
  fillsProperties: boolean | null;
  /** 動いていて、予定があるときだけ入る。 */
  nextRunAt: string | null;
  /** きっかけになったノートのうち、まだ始めていないものの数。 */
  waiting: number;
  /** これまでの1回の費用の平均（円）。まだ働いていないか、残高を使わないサーバーならnull。 */
  averageYen: number | null;
  runs: AgentRun[];
}

/** 承認する人が見た文章を、そのまま送る。違う文章を承認してしまわないようにするため。 */
export const approveAgentSchema = z.strictObject({
  text: z.string().min(1, '依頼したい内容を本文に書いてください').max(200_000),
  webSearch: z.boolean(),
  fillsProperties: z.boolean(),
  timeZone: z.string().max(64).refine(isTimeZone, 'タイムゾーンを読み取れません'),
});

/** 承認するときに、エージェントに許すこと。 */
export type AgentPermission = Pick<
  z.infer<typeof approveAgentSchema>,
  'webSearch' | 'fillsProperties'
>;

/** 承認する前に、できないことが書かれていないかを確かめる。 */
export const checkAgentSchema = approveAgentSchema.omit({ timeZone: true });

/** 指示の中の、エージェントにはできないこと。 */
export interface ImpossiblePart {
  /** 指示に書かれている文字。どこのことか決められなければ空。 */
  quote: string;
  reason: string;
}

/** いまの指示を確かめた結果。指示か、エージェントにできることが変わったら、なかったことになる。 */
export interface AgentCheck extends AgentPermission {
  /** 確かめた指示。画面で書き足した分は、まだ確かめていない。 */
  text: string;
  status: ReplyStatus;
  /** 最後まで確かめられたときだけ入る。空なら、できないことは見つからなかった。 */
  impossible: ImpossiblePart[] | null;
}

/** ノートが、どこから来たか。 */
export type NoteOrigin = { createdAt: string } & (
  | { by: 'person' | 'import'; name: string }
  /** nameは、作ったエージェントのノート。もうなければnull。 */
  | { by: 'agent'; name: string | null }
);

export interface UndoneRun {
  deleted: number;
  /** 人が手を加えたので、残したノート。 */
  kept: string[];
}

/** エージェントが見つけた、つながりの提案。足すと、タイトルの下の欄に入る。 */
export interface LinkSuggestion {
  id: string;
  relation: string;
  target: string;
}
export const decideSuggestionSchema = z.strictObject({ accept: z.boolean() });

// ---- 自動で整える ----

/** AIが自動で入れて、人がまだ触れていない値。型は、「型」という名前の欄として入る。 */
export interface TidiedField {
  name: string;
  /** quoteは、値のよりどころにした、本文の文。 */
  values: { value: string; quote: string }[];
}
export const confirmTidiedSchema = z.strictObject({ name: z.string().min(1).max(200) });

// ---- つながり ----

/** ある関係名で、このノートを指しているノート。 */
export interface LinkingNotes {
  /** プロパティの名前。本文の中のリンクなら空。 */
  relation: string;
  notes: NoteSummary[];
  total: number;
}

/** このノートと同じ先を指している、ほかのノート。 */
export interface SharedTarget extends LinkingNotes {
  title: string;
}

export interface RelatedNotes {
  linking: LinkingNotes[];
  shared: SharedTarget[];
  /** 型か関係名のノートなら、そこに並ぶノートの数。違うノートなら0。 */
  collected: number;
}

// ---- やること ----

/** この名前のノートを開くと、本文の下に、プロジェクト中の、終わっていないチェックリストの行が集まる。 */
export const TASKS_TITLE = 'やること';

export interface Task {
  noteId: string;
  noteTitle: string;
  /** そのノートの中での、行の順。 */
  position: number;
  /** 行を指す印。行番号ではないので、上に行が足されても、違う行を指さない。 */
  mark: string;
  text: string;
  /** 行に書いた日付。いくつかあれば、いちばん早いもの。なければnull。 */
  day: string | null;
}

export interface TaskList {
  /** 日付の近い順。日付のないものは、その後ろに、最近書いたノートから並べる。 */
  tasks: Task[];
  total: number;
  /** ほかの人にだけ頼んであるので、tasksに入れなかった行の数。 */
  others: number;
}

export const tickTaskSchema = z.strictObject({
  noteId: z.uuid(),
  mark: z.string().min(1).max(100),
  isDone: z.boolean(),
});
export type TickTask = z.infer<typeof tickTaskSchema>;

export interface CollectedNote extends ListedNote {
  /** NoteCollectionのcolumnsと同じ順の、このノートの欄にある値。 */
  values: string[][];
}

export interface CollectionGroup {
  /** まとめた先のタイトル。まとめていないとき、まとめる先がないノートの分はnull。 */
  title: string | null;
  notes: CollectedNote[];
}

/** 型のノート（その型のノートの一覧）か、関係名のノート（その関係の先ごとの一覧）。 */
export interface NoteCollection {
  /** 関係名のノートなら、いつもその関係名でまとまっている。選べるのは型のノートだけ。 */
  kind: 'type' | 'relation';
  /** いまのまとめ方。まとめていなければnull。 */
  by: string | null;
  /** まとめるのに使える関係名。多く使われている順。 */
  relations: string[];
  /** クラスのノートで決めたプロパティ。一覧の列になる。決めていなければ空。 */
  columns: string[];
  groups: CollectionGroup[];
  total: number;
  /** 多すぎるときは、新しく書かれたこの数だけを見せる。 */
  shown: number;
}

// ---- 検索 ----

export interface SnippetPart {
  text: string;
  hit: boolean;
}

export interface SearchResult {
  id: string;
  title: string;
  kind: NoteKind;
  /** 見つかった場所の前後。タイトルだけに見つかったなら、本文の書き出し。 */
  snippet: SnippetPart[];
  updatedAt: string;
  isProvisional: boolean;
}

export interface SearchPage {
  results: SearchResult[];
  /** 続きがあれば、次に飛ばす数。 */
  next: number | null;
}

export interface DeletedNote {
  id: string;
  title: string;
  purgeAt: string;
}

export interface NoteVersion {
  id: string;
  savedAt: string;
  names: string[];
}

export interface NoteVersions {
  /** 新しい順。 */
  versions: NoteVersion[];
  /** 続きがあれば、次に渡す場所。 */
  next: number | null;
  /** このプロジェクトで、前の版を残す日数。 */
  days: number;
}

export interface NoteVersionContent extends NoteVersion {
  facts: NoteFacts;
  markdown: string;
}
export * from './days.ts';
export * from './files.ts';
export * from './preset-classes.ts';
export * from './recordings.ts';
export * from './schedule.ts';
export * from './sync.ts';
export * from './triggers.ts';
