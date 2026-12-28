import type { ProjectSummary } from '@brainoid/contract';

let hasAi = false;

/** このサーバーがAIを持っているかは、起動したときに受け取る。 */
export function prepareAi(value: boolean): void {
  hasAi = value;
}
export const serverHasAi = () => hasAi;
/** このプロジェクトで聞けるか。falseなら、AIに関わるものは画面に何も出さない。 */
export const canAsk = (project: ProjectSummary) => hasAi && project.ai;
