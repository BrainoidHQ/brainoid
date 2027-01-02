import { z } from 'zod';

/** カードでの支払いについて、APIと画面が共有する約束。払う画面も、解約の画面も、Stripeが出す。 */

/** renewingは毎月払っている。cancelingは解約した。failingはカードで払えなかった。 */
export const PAYMENT_STATES = ['renewing', 'canceling', 'failing'] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];

/** いまの会費の支払い。 */
export interface PlusPayment {
  state: PaymentState;
  /** この人の1か月の会費。あとから会費を変えても、申し込んだときのまま変わらない。 */
  yen: number;
  /** renewingなら次に払う日時、cancelingなら払った期間が終わる日時、failingなら払えないと無料に戻る日時。 */
  at: string;
}

/** Stripeが開く、支払いの画面のURL。 */
export interface PaymentPage {
  url: string;
}
/** Stripeから戻ってきたときに、URLの `?payment=` に付く印。 */
export const PAYMENT_RETURNS = ['started', 'changed', 'deposited'] as const;
export type PaymentReturn = (typeof PAYMENT_RETURNS)[number];

export const openPaymentSchema = z.strictObject({
  /** cancelは、解約の確認をすぐに開く。allは、カードの変更、領収書、解約の取り消し。 */
  to: z.enum(['all', 'cancel']),
});

/** AIの残高を、1度に買える額（円）。手数料が重くなるので、小さすぎる額は置かない。 */
export const DEPOSIT_YEN = [500, 1_000, 3_000] as const;
/** 1人が、使わずに持っておける、買った残高（円）。まちがいや、盗まれたカードで、大きな額を買えないようにする。 */
export const DEPOSIT_MAX = 10_000;
export const depositSchema = z.strictObject({ yen: z.literal([...DEPOSIT_YEN]) });
