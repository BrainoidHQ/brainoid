import type { NoteKind, ProjectSummary } from '@brainoid/contract';
import { and, eq, isNull } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { notes, projectMembers, projects, users } from '../db/schema.ts';
import { isPaused } from '../guard/pauses.ts';
import { AppError } from '../http/errors.ts';
import { log } from '../log.ts';
import { inProject } from '../notes/notes.ts';
import { type Ears, makeMinutes } from '../recordings/minutes.ts';
import { workAsAgent } from './agent-work.ts';
import { answer } from './answer.ts';
import { answerInChat } from './chatting.ts';
import { checkInstructions } from './checking.ts';
import type { Model } from './model.ts';
import { type FindPicture, findPicture } from './pictures.ts';
import { rewrite } from './rewriting.ts';
import { claimRun, finishRun, isNoteRun, type Run, type RunResult, releaseRun } from './runs.ts';
import { type TidyingModel, tidyNote } from './tidy-work.ts';

/** AIの仕事を1つ受け持つ。頼まれた行への返事も、エージェントの予定の仕事も、チャットの答えも、議事録も、ここから始まる。 */

export interface Place {
  project: ProjectSummary;
  note: { id: string; title: string; kind: NoteKind };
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
  /** 録音を聞くのに要るもの。録音の置き場がなければnull。 */
  ears: Ears | null = null,
  tidying: TidyingModel = { model, effort: 'low' },
): Promise<'finished' | 'taken'> {
  const run = await claimRun(db, runId);
  if (!run) return 'finished';
  if (run === 'taken') return 'taken';
  try {
    const result = await start(db, model, run, lookForPicture, ears, tidying);
    if (!result) {
      await finishRun(db, run, { status: 'stopped', cost: 0 });
      return 'finished';
    }
    await finishRun(db, run, { model: model.name, ...result });
    const { status, problem, cost, usage } = result;
    log.info({ runId, status, problem, cost, ...usage }, 'AIの処理が完了しました');
  } catch (error) {
    if (!(error instanceof AppError)) {
      await releaseRun(db, run.id).catch(() => {});
      throw error;
    }
    // 働いている間に、ノートが削除された。いくらかかったかがわからないので、引かない。
    await finishRun(db, run, { status: 'stopped', model: model.name });
  }
  return 'finished';
}

/** 頼まれてから始めるまでの間に、やめたか、ノートが消えたか、頼んだ人が外れるか止められたか、AIを止めていたら、始めずにnullを返す。 */
async function start(
  db: Database,
  model: Model,
  run: Run,
  lookForPicture: FindPicture,
  ears: Ears | null,
  tidying: TidyingModel,
): Promise<RunResult | null> {
  if (run.stopRequested || (await isPaused(db, 'ai'))) return null;
  const project = await findProject(db, run);
  if (!project) return null;
  if (run.purpose === 'chat') return answerInChat(db, model, run, project);
  if (!isNoteRun(run)) return null;
  const note = await findNote(db, project, run.noteId);
  if (!note) return null;
  const place = { project, note };
  if (run.purpose === 'rewrite') return rewrite(db, model, run, place);
  if (run.purpose === 'minutes') return makeMinutes(db, model, ears, run, place);
  if (run.purpose === 'tidy') return tidyNote(db, tidying, run, place);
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
  const { id, slug, name, aiEnabled: ai, membersConnect, tidyBy } = row.project;
  const { role } = row;
  return { id, slug, name, ai, membersConnect, tidyBy, role, memberCount: 1, purgeAt: null };
}

async function findNote(
  db: Database,
  project: ProjectSummary,
  noteId: string,
): Promise<Place['note'] | null> {
  const [note] = await db
    .select({ id: notes.id, title: notes.title, kind: notes.kind })
    .from(notes)
    .where(and(eq(notes.id, noteId), inProject(project)));
  return note ?? null;
}
