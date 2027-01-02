import type { PublicConfig } from '@brainoid/shared-contract';

let plus: PublicConfig['plus'] = null;

/** 会費のBrainoid Plusがあるか、いくらで、どれだけ広くなるかは、起動したときに受け取る。 */
export function preparePlus(config: Pick<PublicConfig, 'plus'>): void {
  plus = config.plus;
}
/** Plusのないサーバーならnull。Plusに関わるものは、何も出さない。 */
export const getPlus = () => plus;
