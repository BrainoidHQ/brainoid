import type { ProjectSummary } from '@brainoid/contract';

let server = { ai: false, recordings: false, usesBalance: false, tidying: false };

/** このサーバーがAIを持っているか、録音を預かれるか、費用を残高から引くか、ノートを自動で整えられるかは、起動したときに受け取る。 */
export function prepareAi({ ai, recordings, usesBalance, tidying }: typeof server): void {
  server = { ai, recordings, usesBalance, tidying };
}
export const serverHasAi = () => server.ai;
/** falseなら、1人ごとに、1か月に使える量だけが決まっている。 */
export const usesBalance = () => server.usesBalance;
export const serverCanTidy = () => server.tidying;
/** このプロジェクトで聞けるか。falseなら、AIに関わるものは画面に何も出さない。 */
export const canAsk = (project: ProjectSummary) => server.ai && project.ai;
/** 録音を預かれるか。AIを止めたあとも、入れてある録音を聞き、消せるようにする。 */
export const keepsRecordings = () => server.recordings;
/** 録音から議事録を作れるか。 */
export const canRecord = (project: ProjectSummary) => server.recordings && canAsk(project);
