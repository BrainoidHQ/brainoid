import type { Terms } from '@brainoid/contract';

let terms: Terms | null = null;

/** 使う人に同意してもらう文書は、起動したときに受け取る。 */
export function prepareTerms(value: Terms | null): void {
  terms = value;
}
/** 決めていなければnull。そのときは、同意を求めない。 */
export const getTerms = () => terms;
