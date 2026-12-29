import type { PageKind, ProjectSummary } from '@brainoid/contract';
import { and, eq, isNull } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { pages, projectMembers, projects } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { log } from '../log.ts';
import { workAsAgent } from './agent-work.ts';
import { answer } from './answer.ts';
import { checkInstructions } from './checking.ts';
import type { Model } from './model.ts';
import { type FindPicture, findPicture } from './pictures.ts';
import { rewrite } from './rewriting.ts';
import { claimRun, finishRun, type Run, type RunResult, releaseRun } from './runs.ts';

/** AIの仕事を1つ受け持つ。頼まれた行への返事も、エージェントの予定の仕事も、文章を直すのも、ここから始まる。 */

export interface Place {
  project: ProjectSummary;
  page: { id: string; title: string; kind: PageKind };
}

/**
 * finishedなら済んだ（失敗も含む）。takenなら、ほかのサーバーが受け持っている。
 * 思わぬ失敗は例外になり、列がもう一度渡してくる。
 */
export async function work(
  db: Database,
  model: Model,
  runId: string,
  lookForPicture: FindPicture = findPicture,
): Promise<'finished' | 'taken'> {
  const run = await claimRun(db, runId);
  if (!run) return 'finished';
  if (run === 'taken') return 'taken';
  try {
    const place = await findPlace(db, run);
    if (!place || run.stopRequested) {
      await finishRun(db, run, { status: 'stopped', cost: 0 });
      return 'finished';
    }
    const result = await startOf(run)(db, model, run, place, lookForPicture);
    await finishRun(db, run, { model: model.name, ...result });
    const { status, problem, cost, usage } = result;
    log.info({ runId, status, problem, cost, ...usage }, 'AIが仕事を終えました');
  } catch (error) {
    if (!(error instanceof AppError)) {
      await releaseRun(db, run.id).catch(() => {});
      throw error;
    }
    // 働いている間に、ページが削除された。
    await finishRun(db, run, { status: 'stopped', model: model.name });
  }
  return 'finished';
}

type Start = (
  db: Database,
  model: Model,
  run: Run,
  place: Place,
  findPicture: FindPicture,
) => Promise<RunResult>;

function startOf(run: Run): Start {
  if (run.purpose === 'rewrite') return rewrite;
  if (run.checked) return checkInstructions;
  return run.question ? answer : workAsAgent;
}

/** 頼まれてから始めるまでの間に、ページが消えたり、頼んだ人が外れたりしていないか。 */
async function findPlace(db: Database, run: Run): Promise<Place | null> {
  if (!run.userId) return null;
  const [row] = await db
    .select({ project: projects, title: pages.title, kind: pages.kind, role: projectMembers.role })
    .from(pages)
    .innerJoin(projects, and(eq(projects.id, pages.projectId), isNull(projects.deletedAt)))
    .innerJoin(
      projectMembers,
      and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, run.userId)),
    )
    .where(and(eq(pages.id, run.pageId), isNull(pages.deletedAt), eq(projects.aiEnabled, true)));
  if (!row) return null;
  const { id, slug, name, aiEnabled: ai } = row.project;
  return {
    project: { id, slug, name, ai, role: row.role, memberCount: 1, purgeAt: null },
    page: { id: run.pageId, title: row.title, kind: row.kind },
  };
}
