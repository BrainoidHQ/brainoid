import { PAYMENT_STATES } from '@brainoid/account-contract';
import { integer, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { accounts } from '../balance/schema.ts';
import { account } from '../database.ts';

const time = () => timestamp({ withTimezone: true, mode: 'date' });
export const paymentState = account.enum('payment_state', PAYMENT_STATES);

/**
 * カードでの支払い（payments.ts）。1度でも支払いの画面を開いた人の行がある。退会すると消える。
 * 正しいものはStripeにあり、ここにあるのは、最後に聞いたときの写し。カードの番号は、どこにも持たない。
 */
export const cards = account.table('cards', {
  personId: uuid()
    .primaryKey()
    .references(() => accounts.personId),
  /** Stripeでの、この人の番号。 */
  customerId: text().notNull().unique('cards_customer_id_unique'),
  /** 会費の、いまの契約か、最後の契約。1度も申し込んでいなければ空。 */
  subscriptionId: text(),
  /** 空なら、いまは会費を払っていない。 */
  state: paymentState(),
  yen: integer(),
  /** 次に払う日時か、使えなくなる日時（contract.ts の PlusPayment）。契約が終わったあとは、終わった日時。 */
  at: time(),
  /** Plusを使わせる期限。知らせが遅れても止めないように、画面に出すatより長いことがある。 */
  usableUntil: time(),
  /** Stripeに聞き始めた日時。前に聞いた答えが遅れて届いても、新しいものを上書きしない。 */
  askedAt: time().notNull().defaultNow(),
});
