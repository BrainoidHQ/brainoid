import type { PublicConfig } from '@brainoid/shared-contract';

let payments: PublicConfig['payments'] = null;

/** カードで払えるかは、起動したときに受け取る。 */
export function preparePayments(config: Pick<PublicConfig, 'payments'>): void {
  payments = config.payments;
}
/** カードで払えないサーバーならnull。申し込みも、残高の購入も出さない。 */
export const getPayments = () => payments;
