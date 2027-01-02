import type { ProjectSummary } from '@brainoid/notes-contract';
import type { PublicConfig } from '@brainoid/shared-contract';
import { serverHasAi } from '@brainoid/shared-web/ai.ts';

let server = { recordings: false, tidying: false };

/** 録音を預かれるか、ノートを自動で整えられるかは、起動したときに受け取る。 */
export function prepareNoteAi({
  recordings,
  tidying,
}: Pick<PublicConfig, 'recordings' | 'tidying'>): void {
  server = { recordings, tidying };
}
export const serverCanTidy = () => server.tidying;
/** このプロジェクトで聞けるか。falseなら、AIに関わるものは画面に何も出さない。 */
export const canAsk = (project: ProjectSummary) => serverHasAi() && project.ai;
/** 録音を預かれるか。AIを止めたあとも、入れてある録音を聞き、消せるようにする。 */
export const keepsRecordings = () => server.recordings;
/** 録音から議事録を作れるか。 */
export const canRecord = (project: ProjectSummary) => server.recordings && canAsk(project);
