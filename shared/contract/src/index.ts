/** どの製品でも同じ、APIと画面の約束。ここからは、製品のコードを読み込まない。 */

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
  'coupon_too_long',
  'payment_unavailable',
  'too_large',
  'storage_full',
  'too_many_requests',
  'paused',
  'internal',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorBody {
  error: { code: ErrorCode; message: string };
}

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
  /** 製品ごとのアドレス。ログインの画面とアカウントの画面は、accountにだけある。 */
  urls: { notes: string; account: string; drive: string };
  /** 同期サーバーのWebSocketのURL。 */
  syncUrl: string;
  /** このサーバーがAIを持っているか。なければ、AIに関わるものは何も出さない。 */
  ai: boolean;
  /** 録音から議事録を作れるか。ファイルの置き場がなければ、何も出さない。 */
  recordings: boolean;
  /** 画像をノートに入れられるか。画像の置き場がなければ、URLの画像だけになる。 */
  images: boolean;
  /** ノートを自動で整えられるか。できなければ、スイッチも出さない。 */
  tidying: boolean;
  /** 招待かクーポンがないと、登録できないか。 */
  inviteOnly: boolean;
  /** 公開ノートなどの問題を、外部の人が知らせる窓口。決めていなければ、画面に何も出さない。 */
  contactEmail: string | null;
  /** いまの版。決めていなければ、同意を求めない。 */
  terms: Terms | null;
  /** 次の版。効力が生じる日まで、変わることを知らせる。 */
  nextTerms: Terms | null;
  /** AIの費用を、1人ずつの残高から引くか。引かないサーバーでは、月に使える量だけが決まっている。 */
  usesBalance: boolean;
  /** 会費のBrainoid Plusがあれば、1か月の会費（円）と、入れておける大きさ（GB）。なければnullで、画面に何も出さない。 */
  plus: { yen: number; gb: number; freeGb: number } | null;
  /** カードで払えるか。払えないサーバーならnull。 */
  payments: {
    /** 特定商取引法に基づく表記のURL。 */
    disclosureUrl: string | null;
    /** テスト用の支払いにつながっている。お金はかからない。 */
    isTest: boolean;
  } | null;
  version: string;
}

/** 管理画面が、起動したときに受け取るもの。 */
export type AdminConfig = Pick<PublicConfig, 'urls' | 'contactEmail' | 'usesBalance' | 'plus'>;

export interface Me {
  id: string;
  /** 本人のものと確かめられたメールアドレス。なければnull。 */
  email: string | null;
  displayName: string;
  photoUrl: string | null;
  username: string;
  /** 規約が新しくなってから、まだ同意していない。退会と、そのための設定のほかは、同意してから使ってもらう。 */
  mustAgree: boolean;
}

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

/** 退会した人の、履歴での名前。 */
export const WITHDRAWN_NAME = '退会した人';
