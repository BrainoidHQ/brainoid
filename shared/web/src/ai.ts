import type { PublicConfig } from '@brainoid/shared-contract';

let server = { ai: false, usesBalance: false };

/** このサーバーがAIを持っているか、費用を残高から引くかは、起動したときに受け取る。 */
export function prepareAi({ ai, usesBalance }: Pick<PublicConfig, 'ai' | 'usesBalance'>): void {
  server = { ai, usesBalance };
}
export const serverHasAi = () => server.ai;
/** falseなら、1人ごとに、1か月に使える量だけが決まっている。 */
export const usesBalance = () => server.usesBalance;
