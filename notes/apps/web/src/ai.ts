import type { ProjectSummary } from '@brainoid/contract';

let hasAi = false;
let hasRecordings = false;

/** このサーバーがAIを持っているかと、録音を預かれるかは、起動したときに受け取る。 */
export function prepareAi(ai: boolean, recordings: boolean): void {
  hasAi = ai;
  hasRecordings = recordings;
}
export const serverHasAi = () => hasAi;
/** このプロジェクトで聞けるか。falseなら、AIに関わるものは画面に何も出さない。 */
export const canAsk = (project: ProjectSummary) => hasAi && project.ai;
/** 録音を預かれるか。AIを止めたあとも、入れてある録音を聞き、消せるようにする。 */
export const keepsRecordings = () => hasRecordings;
/** 録音から議事録を作れるか。 */
export const canRecord = (project: ProjectSummary) => hasRecordings && canAsk(project);
