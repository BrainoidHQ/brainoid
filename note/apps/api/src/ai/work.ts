import type { PageKind, ProjectSummary } from '@brainoid/contract';
import { and, eq, isNull } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { pages, projectMembers, projects, users } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { log } from '../log.ts';
import { inProject } from '../pages/pages.ts';
import { workAsAgent } from './agent-work.ts';
import { answer } from './answer.ts';
import { answerInChat } from './chatting.ts';
import { checkInstructions } from './checking.ts';
import type { Model } from './model.ts';
import { type FindPicture, findPicture } from './pictures.ts';
import { rewrite } from './rewriting.ts';
import { claimRun, finishRun, isPageRun, type Run, type RunResult, releaseRun } from './runs.ts';

/** AIの仕事を1つ受け持つ。頼まれた行への返事も、エージェントの予定の仕事も、チャットの答えも、ここから始まる。 */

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
    const result = await start(db, model, run, lookForPicture);
    if (!result) {
      await finishRun(db, run, { status: 'stopped', cost: 0 });
      return 'finished';
    }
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

/** 頼まれてから始めるまでの間に、やめたか、ページが消えたか、頼んだ人が外れるか止められていたら、始めずにnullを返す。 */
async function start(
  db: Database,
  model: Model,
  run: Run,
  lookForPicture: FindPicture,
): Promise<RunResult | null> {
  const project = run.stopRequested ? null : await findProject(db, run);
  if (!project) return null;
  if (run.purpose === 'chat') return answerInChat(db, model, run, project);
  if (!isPageRun(run)) return null;
  const page = await findPage(db, project, run.pageId);
  if (!page) return null;
  const place = { project, page };
  if (run.purpose === 'rewrite') return rewrite(db, model, run, place);
  if (run.checked) return checkInstructions(db, model, run);
  return (run.question ? answer : workAsAgent)(db, model, run, place, lookForPicture);
}

async function findProject(db: Database, run: Run): Promise<ProjectSummary | null> {
  if (!run.userId) return null;
  const [row] = await db
    .select({ project: projects, role: projectMembers.role })
    .from(projects)
    .innerJoin(
      projectMembers,
      and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, run.userId)),
    )
    .innerJoin(users, and(eq(users.id, projectMembers.userId), isNull(users.disabledAt)))
    .where(
      and(eq(projects.id, run.projectId), isNull(projects.deletedAt), eq(projects.aiEnabled, true)),
    );
  if (!row) return null;
  const { id, slug, name, aiEnabled: ai } = row.project;
  return { id, slug, name, ai, role: row.role, memberCount: 1, purgeAt: null };
}

async function findPage(
  db: Database,
  project: ProjectSummary,
  pageId: string,
): Promise<Place['page'] | null> {
  const [page] = await db
    .select({ id: pages.id, title: pages.title, kind: pages.kind })
    .from(pages)
    .where(and(eq(pages.id, pageId), inProject(project)));
  return page ?? null;
}
