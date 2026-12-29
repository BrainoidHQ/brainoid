import type { ProjectSummary, Reply } from '@brainoid/contract';
import { readAsked } from '@brainoid/document/server';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { agentRuns } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { log } from '../log.ts';
import { loadDocument } from '../pages/content.ts';
import { getPage } from '../pages/pages.ts';
import { findReadyAgent } from './agents.ts';
import {
  ACTIVE_MAX,
  type AskingDependencies,
  active,
  announce,
  DOLLAR,
  finishRun,
  giveUpAbandoned,
  lockBudget,
  type Run,
  requireAgentBudget,
  requireBudget,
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
  pageId: string,
  question: string,
): Promise<Reply> {
  if (!enqueue || !project.ai) {
    throw new AppError('ai_unavailable', 'このプロジェクトでは、AIを使わない設定になっています');
  }
  await getPage(db, project, pageId);
  const { document, seq } = await loadDocument(db, pageId);
  const asked = seq > 0 ? readAsked(document.encode(), question) : null;
  document.destroy();
  if (!asked || asked.question < 0) {
    throw new AppError('not_found', '頼んだ行が見つかりません。消えていないか確かめてください');
  }
  const agent = asked.agent === null ? null : await findReadyAgent(db, project, asked.agent);

  const { run, isNew } = await db.transaction(async (tx) => {
    await lockBudget(tx);
    await giveUpAbandoned(tx);
    const current = await tx
      .select()
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.projectId, project.id),
          ne(agentRuns.question, ''),
          isNull(agentRuns.checked),
          active,
        ),
      );
    const same = current.find((one) => one.pageId === pageId && one.question === question);
    if (same) return { run: same, isNew: false };
    if (current.length >= ACTIVE_MAX) {
      throw new AppError('ai_busy', 'いま書いている返事が終わってから、もう一度聞いてください');
    }
    await (agent ? requireAgentBudget(tx, env, project.id) : requireBudget(tx, env, project.id));
    const [created] = await tx
      .insert(agentRuns)
      .values({
        projectId: project.id,
        pageId,
        agentId: agent?.id ?? null,
        userId,
        question,
        cost: (agent ? env.AI_AGENT_RUN_USD : env.AI_REPLY_USD) * DOLLAR,
      })
      .returning();
    return { run: created as Run, isNew: true };
  });

  if (isNew) {
    try {
      await enqueue(run);
    } catch (err) {
      log.error({ err, runId: run.id }, 'AIの仕事を渡せませんでした');
      await finishRun(db, run, { status: 'failed', problem: 'unavailable', cost: 0 });
      throw new AppError(
        'ai_unavailable',
        'AIにつながりません。少し待ってから、もう一度聞いてください',
      );
    }
    await announce(db, run);
  }
  return toReply(run, agent?.title ?? null, []);
}
