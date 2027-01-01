import type { PublicConfig, Terms } from '@brainoid/shared-contract';

let current: Terms | null = null;
let next: Terms | null = null;

/** 使う人に同意してもらう文書は、起動したときに受け取る。 */
export function prepareTerms({
  terms,
  nextTerms,
}: Pick<PublicConfig, 'terms' | 'nextTerms'>): void {
  current = terms;
  next = nextTerms;
}
/** 決めていなければnull。そのときは、同意を求めない。 */
export const getTerms = () => current;
/** これから変わる版。変わると決まっていなければnull。 */
export const getNextTerms = () => next;
