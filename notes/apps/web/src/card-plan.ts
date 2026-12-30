import type { CardPlan } from '@brainoid/contract';

let cardPlan: CardPlan | null = null;

/** カードで申し込めるかと、その料金は、起動したときに受け取る。 */
export function prepareCardPlan(value: CardPlan | null): void {
  cardPlan = value;
}
/** 受け付けていなければnull。そのときは、支払いに関わるものを画面に何も出さない。 */
export const getCardPlan = () => cardPlan;
