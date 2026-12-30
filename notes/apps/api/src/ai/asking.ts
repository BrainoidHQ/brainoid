import type { ProjectSummary, Reply } from '@brainoid/contract';
import { readAsked } from '@brainoid/document/server';
import { agentRuns } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { loadDocument } from '../notes/content.ts';
import { getNote } from '../notes/notes.ts';
import { withAccess } from '../projects/access.ts';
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
  requireAgentBudget,
  requireBudget,
  requireRoom,
  toReply,
} from './runs.ts';

/**
 * AIかエージェントに、メンションの行を頼む。同じ行の返事を書いている途中なら、その返事を返す。
 * エージェントは、承認された指示のままのときだけ働く。頼めるのは参加者の全員で、頼んでも権限は増えない。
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
    throw new AppError('not_found', '頼んだ行が見つかりません。消えていないか確かめてください');
  }
  const agent = asked.agent === null ? null : await findReadyAgent(db, project, asked.agent);

  const { run, isNew } = await withAccess(db, project, userId, async (tx) => {
    await lockBudget(tx);
    await giveUpAbandoned(tx);
    const current = await listActive(tx, project.id);
    const same = current.find((one) => one.noteId === noteId && one.question === question);
    if (same) return { run: same, isNew: false };
    requireRoom(current);
    await (agent
      ? requireAgentBudget(tx, env, agent.approvedBy, userId)
      : requireBudget(tx, env, userId));
    const [created] = await tx
      .insert(agentRuns)
      .values({
        projectId: project.id,
        noteId,
        agentId: agent?.id ?? null,
        userId,
        payerId: agent?.approvedBy ?? userId,
        question,
        cost: (agent ? env.AI_AGENT_RUN_USD : env.AI_REPLY_USD) * DOLLAR,
      })
      .returning();
    return { run: created as Run, isNew: true };
  });

  if (isNew) {
    await handOver(db, enqueue, run);
    await announce(db, run);
  }
  return toReply(run, agent?.title ?? null, []);
}
