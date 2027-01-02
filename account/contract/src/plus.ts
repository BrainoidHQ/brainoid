import type { PlusPayment } from '../payments/contract.ts';

/** Brainoid Plusについて、APIと画面が共有する約束。会費と、どれだけ広く使えるかは、サーバーの設定で決める。 */

/** クーポンで、会費を無料にできる月数の選択肢。 */
export const PLUS_MONTHS = [1, 3, 6, 12] as const;
/** 無料の期間を重ねられるのは、先のこの月数まで。会費を払った期間は、数えない。 */
export const PLUS_MONTHS_MAX = 12;
/** 終わる何日前から、画面の上で知らせるか。 */
export const PLUS_NOTICE_DAYS = 7;

/** 1人の、Plusの様子。 */
export interface Plus {
  isActive: boolean;
  /** いま使えて、このままだと終わるなら、その日時。会費を払い続ける人と、使えない人はnull。 */
  endsAt: string | null;
  /** 会費の支払い。払っていなければnull。 */
  payment: PlusPayment | null;
  /** 会費を払ったことがあるか。終わったあとも、領収書を見られるようにする。 */
  hasReceipts: boolean;
}
