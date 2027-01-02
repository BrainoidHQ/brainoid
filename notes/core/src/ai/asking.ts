import type { ProjectSummary, Reply } from '@brainoid/notes-contract';
import { readAsked } from '@brainoid/notes-document/server';
import { AppError } from '@brainoid/shared-server';
import { loadDocument } from '../notes/content.ts';
import { getNote } from '../notes/notes.ts';
import { withAccess } from '../projects/access.ts';
import { agentRuns } from '../schema.ts';
import { findReadyAgent } from './agents.ts';
import {
  type AskingDependencies,
  announce,
  DOLLAR,
  giveUpAbandoned,
  handOver,
  listActive,
  lockBudget,
  type Run,
  requireBudget,
  requireRoom,
  toReply,
} from './runs.ts';

/**
 * AIかエージェントに、メンションの行を頼む。同じ行の返事を書いている途中なら、その返事を返す。
 * エージェントは、承認された指示のままのときだけ働く。頼めるのは参加者の全員で、頼んでも権限は増えない。
 * 費用は、エージェントでも、承認した人ではなく、頼んだ人から引く。ほかの人の残高を、勝手に減らさない。
 */
export async function askForReply(
  { db, env, enqueue }: AskingDependencies,
  project: ProjectSummary,
  userId: string,
  noteId: string,
  question: string,
): Promise<Reply> {
  if (!enqueue || !project.ai) {
    throw new AppError('ai_unavailable', 'このプロジェクトでは、AIを使わない設定になっています');
  }
  await getNote(db, project, noteId);
  const { document, seq } = await loadDocument(db, noteId);
  const asked = seq > 0 ? readAsked(document.encode(), question) : null;
  document.destroy();
  if (!asked || asked.question < 0) {
    throw new AppError(
      'not_found',
      '依頼した行が見つかりません。削除されていないか確認してください',
    );
  }
  const agent = asked.agent === null ? null : await findReadyAgent(db, project, asked.agent);

  const { run, isNew } = await withAccess(db, project, userId, async (tx) => {
    await lockBudget(tx);
    await giveUpAbandoned(tx);
    const current = await listActive(tx, project.id);
    const same = current.find((one) => one.noteId === noteId && one.question === question);
    if (same) return { run: same, isNew: false };
    requireRoom(current);
    const reserved = await (agent
      ? requireBudget(tx, env, userId, 'mention', env.AI_AGENT_RUN_USD * DOLLAR)
      : requireBudget(tx, env, userId, 'ask'));
    const [created] = await tx
      .insert(agentRuns)
      .values({
        projectId: project.id,
        noteId,
        ...reserved,
        agentId: agent?.id ?? null,
        approvedBy: agent?.approvedBy ?? null,
        userId,
        question,
      })
      .returning();
    return { run: created as Run, isNew: true };
  });

  if (isNew) {
    await handOver(db, enqueue, run);
    await announce(db, run);
  }
  return toReply(run, agent?.title ?? null, [], null);
}
