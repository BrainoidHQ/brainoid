import type { ProjectSummary } from '@brainoid/contract';

let hasAi = false;
let hasRecordings = false;
let hasBalance = false;

/** このサーバーがAIを持っているか、録音を預かれるか、費用を残高から引くかは、起動したときに受け取る。 */
export function prepareAi(options: {
  ai: boolean;
  recordings: boolean;
  usesBalance: boolean;
}): void {
  hasAi = options.ai;
  hasRecordings = options.recordings;
  hasBalance = options.usesBalance;
}
export const serverHasAi = () => hasAi;
/** falseなら、1人ごとに、1か月に使える量だけが決まっている。 */
export const usesBalance = () => hasBalance;
/** このプロジェクトで聞けるか。falseなら、AIに関わるものは画面に何も出さない。 */
export const canAsk = (project: ProjectSummary) => hasAi && project.ai;
/** 録音を預かれるか。AIを止めたあとも、入れてある録音を聞き、消せるようにする。 */
export const keepsRecordings = () => hasRecordings;
/** 録音から議事録を作れるか。 */
export const canRecord = (project: ProjectSummary) => hasRecordings && canAsk(project);
