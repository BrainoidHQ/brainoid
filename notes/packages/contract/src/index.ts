import { z } from 'zod';
import { PRESET_CLASSES } from './preset-classes.ts';
import { isTimeZone } from './schedule.ts';

/** APIと画面が共有する約束。ここを変えると両方の型検査に効く。 */

/** ログインに使えるサービス。画面にも、この順に並ぶ。 */
export const SIGN_IN_PROVIDERS = ['google', 'github'] as const;
export type SignInProvider = (typeof SIGN_IN_PROVIDERS)[number];

export const ROLES = ['owner', 'member'] as const;
export type Role = (typeof ROLES)[number];

/** 削除したプロジェクトを元に戻せる日数。過ぎると完全に消える。 */
export const PROJECT_RETENTION_DAYS = 30;
/** 1つのプロジェクトが持てる、URLの名前の数。前の名前も持ち続けるので、ひとり占めを防ぐ。 */
export const PROJECT_SLUGS_MAX = 10;
/** 招待リンクが使える日数。 */
export const INVITE_VALID_DAYS = 7;

export const ERROR_CODES = [
  'bad_request',
  'unauthenticated',
  'stale_sign_in',
  'provider_unavailable',
  'invite_required',
  'account_disabled',
  'terms_required',
  'forbidden',
  'not_found',
  'slug_taken',
  'title_taken',
  'username_taken',
  'last_owner',
  'ai_unavailable',
  'ai_busy',
  'ai_limit',
  'agent_changed',
  'invite_invalid',
  'coupon_invalid',
  'payment_unavailable',
  'too_large',
  'too_many_requests',
  'internal',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorBody {
  error: { code: ErrorCode; message: string };
}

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
    'URLの名前は、半角の英小文字、数字、ハイフンで3〜32文字にしてください',
  );

export const createProjectSchema = z.strictObject({ name: projectNameSchema });
export const updateProjectSchema = z
  .strictObject({
    name: projectNameSchema.optional(),
    slug: slugSchema.optional(),
    /** このプロジェクトで、AIに聞けるようにするか。 */
    ai: z.boolean().optional(),
  })
  .refine(
    (value) => Object.values(value).some((change) => change !== undefined),
    '変更する内容がありません',
  );
export const updateMemberSchema = z.strictObject({ role: z.enum(ROLES) });
export const inviteTokenSchema = z.strictObject({ token: z.string().min(1).max(200) });

/** 規約の版。効力が生じる日で呼ぶ。 */
export const termsVersionSchema = z.iso.date();
export const agreeSchema = z.strictObject({ version: termsVersionSchema });
/** 登録の入口にもなるので、画面に出した規約の版も受け取る。 */
export const acceptInviteSchema = inviteTokenSchema.extend({
  agreedTerms: termsVersionSchema.optional(),
});

/**
 * 本人が決める、サービス全体で1人だけの名前。重なりは `noteKey` で比べる。
 * `[[名前.icon]]` や `@名前` と本文に書くので、かっこや空白は使えない。見た目が同じ名前を作れないように、
 * 見えない文字も断る。「@taroさん」の名前の終わりがわかるように、英数字と日本語も混ぜられない。
 */
export const usernameSchema = z
  .string()
  .trim()
  .min(1, 'ユーザー名を入力してください')
  .max(30, 'ユーザー名は30文字までです')
  .regex(
    /^(?:(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{M}\p{N}_-])+$/u,
    'ユーザー名に使えるのは、文字、数字、「-」、「_」だけです',
  )
  .refine(
    (name) => /^[\w-]+$/.test(name) || !/^[\w-]/.test(name),
    '英数字で始まるユーザー名には、英数字、「-」、「_」だけを使えます',
  )
  // 「а」（キリル文字）と「a」のように、見分けられない文字を混ぜた名前で、ほかの人になりすませないようにする。
  .refine(
    (name) =>
      !(/\p{Script=Latin}/u.test(name) && /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(name)),
    'ユーザー名に、見分けにくい別の文字が混ざっています',
  )
  .refine((name) => !isAiName(name), 'この名前は、AIへのメンションに使っています');
export const updateAccountSchema = z.strictObject({ username: usernameSchema });

/** 参加者の一覧や履歴に出る名前。ほかの人と重なってもよい。 */
export const updateProfileSchema = z.strictObject({
  displayName: z
    .string()
    .trim()
    .min(1, '名前を入力してください')
    .max(50, '名前は50文字までです')
    // 並びを逆にする文字があると、隣の文字まで読めなくなる。
    .regex(/^[^\p{Cc}\p{Bidi_Control}]+$/u, '名前に、使えない文字が入っています')
    .regex(/[\p{L}\p{N}\p{S}]/u, '名前には、文字か数字を入れてください')
    .refine(
      (name) => ![AI_NAME, WITHDRAWN_NAME, NAMELESS].map(noteKey).includes(noteKey(name)),
      'この名前は、履歴などで別の意味に使っています',
    ),
  /** falseにすると、名前の1文字目を出す。 */
  usesPhoto: z.boolean(),
});
export type ProfileUpdate = z.infer<typeof updateProfileSchema>;

/** 使う人が同意する文書。 */
export interface Terms {
  /** 利用規約のURL。 */
  url: string;
  /** プライバシーポリシーのURL。 */
  privacyUrl: string;
  /** 効力が生じる日。 */
  version: string;
  /** 同意するときに、文書を開かなくても読めるように示す要点。 */
  points: string[];
  /** 前の版から変わったこと。最初の版ならnull。 */
  changes: string | null;
}

export interface PublicConfig {
  auth: {
    apiKey: string;
    authDomain: string;
    projectId: string;
    /** ログインの画面に出すサービス。1つはある。 */
    providers: SignInProvider[];
    /** 手元の開発でだけ入る。本番のAPIは、この値があると起動しない。 */
    emulatorUrl: string | null;
  };
  /** 同期サーバーのWebSocketのURL。 */
  syncUrl: string;
  /** このサーバーがAIを持っているか。なければ、AIに関わるものは何も出さない。 */
  ai: boolean;
  /** 録音から議事録を作れるか。ファイルの置き場がなければ、何も出さない。 */
  recordings: boolean;
  /** 招待かクーポンがないと、登録できないか。 */
  inviteOnly: boolean;
  /** 公開ノートなどの問題を、外の人が知らせる窓口。決めていなければ、画面に何も出さない。 */
  contactEmail: string | null;
  /** いまの版。決めていなければ、同意を求めない。 */
  terms: Terms | null;
  /** 次の版。効力が生じる日まで、変わることを知らせる。 */
  nextTerms: Terms | null;
  /** カードでの申し込み。受け付けていなければ、支払いに関わるものは何も出さない。 */
  cardPlan: CardPlan | null;
  version: string;
}

export interface Me {
  id: string;
  /** 本人のものと確かめられたメールアドレス。なければnull。 */
  email: string | null;
  displayName: string;
  photoUrl: string | null;
  username: string;
  /** このサービスを運営する人か。クーポンを作れて、人の利用と、ノートの一般公開を止められる。 */
  isAdmin: boolean;
  /** 規約が新しくなってから、まだ同意していない。退会と、そのための設定のほかは、同意してから使ってもらう。 */
  mustAgree: boolean;
}

/** 退会すると、どうなるか。 */
export interface Withdrawal {
  /** 自分だけのプロジェクト。一緒に、完全に消える。 */
  vanishing: Pick<ProjectSummary, 'slug' | 'name'>[];
  /** ほかの人がいて、所有者は自分だけのプロジェクト。1つでもあれば、退会できない。 */
  blocking: Pick<ProjectSummary, 'slug' | 'name'>[];
  /** カードで払っているか。退会すると、支払いもすぐに終わる。 */
  isPaying: boolean;
}

export interface ProjectSummary {
  id: string;
  /** 今のURLの名前。前の名前で開いたときも、今の名前が入る。 */
  slug: string;
  name: string;
  role: Role;
  memberCount: number;
  /** AIに聞けるようにしているか。所有者が切り替える。 */
  ai: boolean;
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

// ---- プラン ----

/** 人ごとのプラン。ノートの機能はどちらも同じで、毎月使えるAIの量だけが違う。 */
export const PLANS = ['free', 'ai'] as const;
export type Plan = (typeof PLANS)[number];
export const PLAN_NAMES: Record<Plan, string> = { free: '無料プラン', ai: 'AIプラン' };

export interface AccountPlan {
  plan: Plan;
  /** AIプランが終わる日時。無料プランか、期限がないか、カードで払い続けていればnull。 */
  endsAt: string | null;
  payment: CardPayment | null;
  /** カードで払ったことがあるか。支払いが終わったあとも、領収書を見られるようにする。 */
  hasReceipts: boolean;
  /** 1か月に使えるAIのうち、使った割合。0から1。自分が頼んだ分と、自分が承認したエージェントの分を数える。 */
  used: number;
  /**
   * 使った分が0に戻る日時。カードで払っている人は次に払う日時で、ほかの人は次の月の初め。
   * カードの解約か失敗で、次に払う日が決まっていなければnull。
   */
  resetsAt: string | null;
}

/** これから申し込む人に見せる、AIプランの中身。 */
export interface CardPlan {
  /** 1か月の料金。消費税を含む。 */
  yen: number;
  /** 毎月使えるAIの量が、無料プランの何倍か。無料プランで使えなければnull。 */
  times: number | null;
  /** 特定商取引法に基づく表記のURL。 */
  disclosureUrl: string | null;
  /** Stripeのテスト用の環境につないでいるか。本物のカードでは払えない。 */
  isTest: boolean;
}

/** renewingは毎月払っている。cancelingは解約した。failingはカードで払えなかった。 */
export const PAYMENT_STATES = ['renewing', 'canceling', 'failing'] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];

/** いまのカードでの支払い。払っていなければ、これごとない。 */
export interface CardPayment {
  state: PaymentState;
  /** この人の1か月の料金。あとから料金を変えても、申し込んだときのまま変わらない。 */
  yen: number;
  /** renewingなら次に払う日時、cancelingなら使える期間が終わる日時、failingなら無料プランに戻る日時。 */
  at: string;
}

/** Stripeが開く、支払いの画面のURL。 */
export interface PaymentPage {
  url: string;
}
export const openPaymentSchema = z.strictObject({
  /** cancelは、解約の確認をすぐに開く。allは、カードの変更、領収書、解約の取り消し。 */
  to: z.enum(['all', 'cancel']),
});

/** クーポンのリンクを、受け取ってから使い始められる日数。 */
export const COUPON_VALID_DAYS = 30;
/** AIプランを無料で使える月数の選択肢。ほかに、期限なしも選べる。 */
export const COUPON_MONTHS = [1, 3, 6, 12] as const;
export const COUPON_PEOPLE_MAX = 100;
export const COUPON_MEMO_MAX = 60;

export const createCouponSchema = z.strictObject({
  /** だれに渡すかの覚え書き。受け取った人には見せない。 */
  memo: z.string().trim().max(COUPON_MEMO_MAX, `メモは${COUPON_MEMO_MAX}文字までです`),
  /** 使い始めてから、無料で使える月数。nullなら期限なし。 */
  months: z.literal(COUPON_MONTHS).nullable(),
  people: z
    .int('人数は、整数で入力してください')
    .min(1, '人数は1人からです')
    .max(COUPON_PEOPLE_MAX, `人数は${COUPON_PEOPLE_MAX}人までです`),
});
export type CreateCoupon = z.infer<typeof createCouponSchema>;
export const couponTokenSchema = inviteTokenSchema;
export const applyCouponSchema = acceptInviteSchema;

export interface Coupon {
  id: string;
  memo: string;
  months: number | null;
  /** 使える人数と、もう使った人数。 */
  people: number;
  useCount: number;
  createdAt: string;
  /** これから使い始められる期限。使い始めた人のプランは、この日を過ぎても続く。 */
  expiresAt: string;
  isRevoked: boolean;
  /** 使った人のうち、いまもアカウントがある人。 */
  usedBy: { userId: string; displayName: string; endsAt: string | null }[];
}

/** クーポンを作った直後にだけ返る。tokenはサーバーにも残らない。 */
export interface CreatedCoupon extends Coupon {
  token: string;
}

export interface CouponPreview {
  months: number | null;
  expiresAt: string;
}

/** クーポンを使った結果。 */
export interface UsedCoupon {
  /** AIプランが終わる日時。期限がなければnull。 */
  endsAt: string | null;
}

// ---- 運営する人が見る、利用者 ----

/** 使った量を、何日分まで合わせて見せるか。 */
export const USAGE_DAYS = 30;
/** 一度に見せる人数。 */
export const PEOPLE_MAX = 50;
/** 一覧の見方。上の3つは、その量が多い順に並べる。stoppedは、利用を止めている人だけを見せる。 */
export const PEOPLE_VIEWS = ['ai', 'writing', 'refusals', 'stopped'] as const;
export type PeopleView = (typeof PEOPLE_VIEWS)[number];

export const findPeopleSchema = z.strictObject({
  view: z.enum(PEOPLE_VIEWS),
  /** 名前、ユーザー名、メールアドレスの一部か、ログに残った番号。空なら全員。 */
  query: z.string().trim().max(200),
});

/** 運営する人に見せるのは、使った量だけ。何を書いたかも、どのプロジェクトにいるかも見せない。 */
export interface PersonUsage {
  id: string;
  displayName: string;
  username: string | null;
  email: string | null;
  photoUrl: string | null;
  plan: Plan;
  /** 運営する人の利用は止められない。 */
  isAdmin: boolean;
  /** AIの費用（ドル）。 */
  aiDollars: number;
  writtenBytes: number;
  /** 上限に届いて断った時間（分）。 */
  refusedMinutes: number;
  /** 利用を止めていれば、その日時と理由。 */
  stopped: { at: string; reason: string } | null;
}

export const STOP_REASON_MAX = 500;
const stopReasonSchema = z
  .string()
  .trim()
  .min(1, '止める理由を入力してください')
  .max(STOP_REASON_MAX, `理由は${STOP_REASON_MAX}文字までです`);
/** 止められた本人に見せる。 */
export const stopPersonSchema = z.strictObject({ reason: stopReasonSchema });

// ---- ノート ----

/** 退会した人の、履歴での名前。 */
export const WITHDRAWN_NAME = '退会した人';
/** ログインに使ったサービスから、名前がわからなかった人の、仮の名前。 */
export const NAMELESS = '名前のない人';

export const NOTE_TITLE_MAX = 200;

/**
 * 同じノートを指すかどうかの基準。全角と半角、大文字と小文字、空白の数の違いは無視する。
 * データベースの一意制約にも使うので、変えるときは既存の行の作り直しが要る。
 */
export const noteKey = (title: string) =>
  title.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();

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
        'タイトルを「/」で始めることはできません。ほかのプロジェクトへのリンクと、見分けられなくなります',
      )
      .refine(
        (title) => title === ICON_SUFFIX || !title.endsWith(ICON_SUFFIX),
        `タイトルを「${ICON_SUFFIX}」で終えることはできません。人のアイコンと、見分けられなくなります`,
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

/** ノートの型を表す名前。プロパティの名前には使えない。 */
export const TYPE_RELATIONS: readonly string[] = ['type', '型'];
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

/** プロジェクトの参加者にも見せる。 */
export const stopPublicationSchema = z.strictObject({ reason: stopReasonSchema });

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

/** 行に `@AI` と書いてEnterを押すと、下に返事が来る。返事は `[[AI.icon]]` から始まる。人には使えない名前。 */
export const AI_NAME = 'AI';
export const isAiName = (name: string) => noteKey(name) === noteKey(AI_NAME);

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
    request: z.string().trim().min(1, 'どう直すかを書いてください').max(REWRITE_REQUEST_MAX),
  }),
]);
export type RewriteOrder = z.infer<typeof rewriteOrderSchema>;

export const requestRewriteSchema = z.strictObject({
  order: rewriteOrderSchema,
  text: z
    .string()
    .max(REWRITE_TEXT_MAX, '選んだ文章が長すぎます。短く分けて選んでください')
    .refine((text) => text.trim() !== '', '直す文章を選んでください'),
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
    .min(1, '聞きたいことを書いてください')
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
  runs: AgentRun[];
}

/** 承認する人が見た文章を、そのまま送る。違う文章を承認してしまわないようにするため。 */
export const approveAgentSchema = z.strictObject({
  text: z.string().min(1, '頼みたいことを、本文に書いてください').max(200_000),
  webSearch: z.boolean(),
  fillsProperties: z.boolean(),
  timeZone: z.string().max(64).refine(isTimeZone, '時刻の地域を読み取れません'),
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

export interface NoteVersionContent extends NoteVersion {
  facts: NoteFacts;
  markdown: string;
}
export * from './days.ts';
export * from './preset-classes.ts';
export * from './recordings.ts';
export * from './schedule.ts';
export * from './sync.ts';
export * from './triggers.ts';
