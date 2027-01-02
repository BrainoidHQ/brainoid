import { AI_NAME, isAiName, nameKey, WITHDRAWN_NAME } from '@brainoid/shared-contract';
import { z } from 'zod';

/** 利用者と、その登録について、APIと画面が共有する約束。 */

/** 招待かクーポンのリンクに入っている、推測できない文字。 */
export const inviteTokenSchema = z.strictObject({ token: z.string().min(1).max(200) });

/** 規約の版。効力が生じる日で呼ぶ。 */
export const termsVersionSchema = z.iso.date();
export const agreeSchema = z.strictObject({ version: termsVersionSchema });
/** 登録の入口にもなるので、画面に出した規約の版も受け取る。 */
export const acceptInviteSchema = inviteTokenSchema.extend({
  agreedTerms: termsVersionSchema.optional(),
});

/** ログインに使ったサービスから、名前がわからなかった人の、仮の名前。 */
export const NAMELESS = '名前のない人';

/**
 * 本人が決める、サービス全体で1人だけの名前。重なりは `nameKey` で比べる。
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
    'ユーザー名に、見た目が似た別の文字が混ざっています',
  )
  .refine((name) => !isAiName(name), 'この名前は、AIへのメンションに使われています');
export const updateAccountSchema = z.strictObject({ username: usernameSchema });

/** 参加者の一覧や履歴に出る名前。ほかの人と重なってもよい。 */
export const updateProfileSchema: z.ZodType<ProfileUpdate> = z.strictObject({
  displayName: z
    .string()
    .trim()
    .min(1, '名前を入力してください')
    .max(50, '名前は50文字までです')
    // 並びを逆にする文字があると、隣の文字まで読めなくなる。
    .regex(/^[^\p{Cc}\p{Bidi_Control}]+$/u, '名前に使えない文字が含まれています')
    .regex(/[\p{L}\p{N}\p{S}]/u, '名前には文字か数字を含めてください')
    .refine(
      (name) => ![AI_NAME, WITHDRAWN_NAME, NAMELESS].map(nameKey).includes(nameKey(name)),
      'この名前は、履歴などで別の意味に使われています',
    ),
  /** falseにすると、名前の1文字目を出す。 */
  usesPhoto: z.boolean(),
});

/** 本人が決める、ほかの人から見える名前と写真。 */
export interface ProfileUpdate {
  displayName: string;
  /** falseにすると、名前の1文字目を出す。 */
  usesPhoto: boolean;
}

/** 退会すると、どうなるか。 */
export interface Withdrawal {
  /** 自分だけのプロジェクト。一緒に、完全に消える。 */
  vanishing: { slug: string; name: string }[];
  /** ほかの人がいて、所有者は自分だけのプロジェクト。1つでもあれば、退会できない。 */
  blocking: { slug: string; name: string }[];
  /** 残っているAIの残高（円）。退会すると、一緒に消える。 */
  balanceYen: number;
  /** そのうち、買った分の残り。払ったカードに返す。 */
  returnedYen: number;
  /** Brainoid Plusが終わる日時。残りの期間も、一緒に消える。使っていないか、会費を払い続けていればnull。 */
  plusUntil: string | null;
  /** カードで会費を払っているか。退会すると、すぐに終わる。 */
  isPaying: boolean;
}

// ---- 運営する人が見る、利用者 ----

/** 使った量を、何日分まで合わせて見せるか。 */
export const USAGE_DAYS = 30;
/** 一度に見せる人数。 */
export const PEOPLE_MAX = 50;
/** 一覧の見方。上の3つは、その量が多い順に並べる。stoppedは、利用を止めている人だけを見せる。 */
export const PEOPLE_VIEWS = ['ai', 'writing', 'refusals', 'stopped'] as const;
export type PeopleView = (typeof PEOPLE_VIEWS)[number];

/** 運営する人に見せるのは、使った量だけ。何を書いたかも、どのプロジェクトにいるかも見せない。 */
export interface PersonUsage {
  id: string;
  displayName: string;
  username: string | null;
  email: string | null;
  photoUrl: string | null;
  /** AIの残高（円）。残高を使わないサーバーならnull。 */
  balanceYen: number | null;
  /** Brainoid Plusを使っていれば、終わる日時。会費を払い続けていれば、終わりはない。 */
  plus: { endsAt: string | null } | null;
  /** 運営する人の利用は止められない。 */
  isAdmin: boolean;
  /** AIの費用（ドル）。 */
  aiDollars: number;
  writtenBytes: number;
  /** 上限に届いて断った時間（分）。 */
  refusedMinutes: number;
  /** 利用を止めていれば、その日時と理由。自動で止めたなら、untilに、元に戻る日時。 */
  stopped: { at: string; reason: string; until: string | null } | null;
}
