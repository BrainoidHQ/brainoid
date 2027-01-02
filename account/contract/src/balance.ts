import { z } from 'zod';
import { PLUS_MONTHS, type Plus } from './plus.ts';

/** AIの残高について、APIと画面が共有する約束。どの製品の画面からも使うので、製品の側の約束は読み込まない。 */

/** もらった残高を使える月数。買った残高には、期限がない。 */
export const GIVEN_MONTHS = 6;
/** 自動で動くAIが、1か月に使える額のはじめの値。本人が変えられる。 */
export const AUTO_LIMIT_YEN = 500;
export const AUTO_LIMIT_MAX = 10_000;
/** 残高がこれを切ったら、自動で動くAIは休む。残りは、手で頼むAIのために取っておく。 */
export const AUTO_RESERVE_YEN = 100;

/** trialは登録したときのお試し、giftはクーポンなどでもらった分、depositは買った分。この順に使う。 */
export const CREDIT_KINDS = ['trial', 'gift', 'deposit'] as const;
export type CreditKind = (typeof CREDIT_KINDS)[number];

/** 本人に見せるAIの残り。金額は円で、1円未満も入る。 */
export type AiAccount = AiBalance | AiAllowance;

/** 残高から、使った分だけ引く。 */
export interface AiBalance {
  kind: 'balance';
  yen: number;
  /** もらった分。使う順に並ぶ。 */
  given: { kind: Exclude<CreditKind, 'deposit'>; yen: number; expiresAt: string | null }[];
  bought: number;
  /** 今月の使いみち。多い順。 */
  month: { product: string; use: string; isAuto: boolean; yen: number }[];
  auto: { limitYen: number; usedYen: number };
}

/** 買って、まだ使われていない残高の、全員の合計（円）。運営する人に見せる。 */
export interface UnusedBalance {
  yen: number;
}

/** 残高を使わないサーバー。1人が1か月に使える量だけが決まっている。 */
export interface AiAllowance {
  kind: 'allowance';
  /** 使った割合。0から1。 */
  used: number;
  /** 使った分が0に戻る日時。 */
  resetsAt: string;
}

/**
 * 1回だけ見せる知らせ。lowは残高が少なくなった、autoは自動で動くAIが月の上限に達した。
 * plusFailingは会費を引き落とせなかった、plusEndingはPlusがもうすぐ終わる、plusEndedは終わった。
 */
export const ACCOUNT_NOTICES = ['plusFailing', 'low', 'auto', 'plusEnding', 'plusEnded'] as const;
export const accountNoticeSchema = z.enum(ACCOUNT_NOTICES);
export type AccountNotice = z.infer<typeof accountNoticeSchema>;

/** 残高を使った場所。名前と、その製品の中での開き方。 */
export interface UsePlace {
  title: string;
  path: string;
}

/** 残高から引いた1回分。 */
export interface UseLine {
  id: string;
  product: string;
  use: string;
  isAuto: boolean;
  yen: number;
  at: string;
  /** どこで使ったか。見る人が、いまも開けるものだけを、製品の側が入れる。 */
  place: UsePlace | null;
}
export interface UsePage {
  lines: UseLine[];
  /** 続きがあれば、次に渡す値。 */
  next: string | null;
}

export const autoLimitSchema = z.strictObject({
  yen: z
    .int('上限は整数で入力してください')
    .min(0, '上限は0円からです')
    .max(AUTO_LIMIT_MAX, `上限は${AUTO_LIMIT_MAX.toLocaleString('ja-JP')}円までです`),
});

// ---- クーポン ----

/** クーポンのリンクを、受け取ってから使える日数。 */
export const COUPON_VALID_DAYS = 30;
/** クーポンで渡せる残高の選択肢。Plusの月数（PLUS_MONTHS）と、両方を1枚に入れてもよい。 */
export const COUPON_YEN = [500, 1_000, 3_000, 5_000] as const;
export const COUPON_PEOPLE_MAX = 100;
export const COUPON_MEMO_MAX = 60;

export const createCouponSchema = z
  .strictObject({
    /** だれに渡すかの覚え書き。受け取った人には見せない。 */
    memo: z.string().trim().max(COUPON_MEMO_MAX, `メモは${COUPON_MEMO_MAX}文字までです`),
    /** 渡さないものは0にする。 */
    yen: z.literal([0, ...COUPON_YEN]),
    months: z.literal([0, ...PLUS_MONTHS]),
    people: z
      .int('人数は整数で入力してください')
      .min(1, '人数は1人からです')
      .max(COUPON_PEOPLE_MAX, `人数は${COUPON_PEOPLE_MAX}人までです`),
  })
  .refine(({ yen, months }) => yen + months > 0, 'AIの残高かPlusの無料期間を選択してください');
export type CreateCoupon = z.infer<typeof createCouponSchema>;

export interface Coupon {
  id: string;
  memo: string;
  /** 1人に渡す残高（円）と、Plusを無料で使える月数。渡さないものは0。 */
  yen: number;
  months: number;
  /** 使える人数と、もう使った人数。 */
  people: number;
  useCount: number;
  createdAt: string;
  /** クーポンを使える期限。もらったものは、この日を過ぎても残る。 */
  expiresAt: string;
  isRevoked: boolean;
  /** 使った人のうち、いまもアカウントがある人。 */
  usedBy: { personId: string; displayName: string }[];
}

/** クーポンを作った直後にだけ返る。tokenは、打ち込むこともできるコードで、サーバーにも残らない。 */
export interface CreatedCoupon extends Coupon {
  token: string;
}

export interface CouponPreview {
  yen: number;
  months: number;
  expiresAt: string;
}

/** クーポンを使った結果。 */
export interface UsedCoupon {
  /** もらったもの。なければ0。 */
  yen: number;
  months: number;
  /** 使ったあとの残高と、Plusの様子。 */
  balanceYen: number;
  plus: Plus;
}

/** 運営する人が、1人に足せる額。 */
export const GIFT_MAX = 10_000;
export const giveSchema = z.strictObject({
  yen: z
    .int('金額は整数で入力してください')
    .min(1, '金額は1円からです')
    .max(GIFT_MAX, `一度に追加できるのは${GIFT_MAX.toLocaleString('ja-JP')}円までです`),
});
