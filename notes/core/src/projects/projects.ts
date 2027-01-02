import { users } from '@brainoid/account-core';
import {
  PROJECT_RETENTION_DAYS,
  PROJECT_SLUGS_MAX,
  type ProjectSummary,
  slugSchema,
  type updateProjectSchema,
} from '@brainoid/notes-contract';
import {
  AppError,
  type Database,
  isUniqueViolation,
  type Queryable,
  randomLetters,
} from '@brainoid/shared-server';
import { and, asc, count, eq, exists, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { publish } from '../bus.ts';
import { notes, projectMembers, projectSlugs, projects } from '../schema.ts';
import { projectNotFound } from './missing.ts';

const DAY = 24 * 60 * 60 * 1000;
const SLUG_CONSTRAINT = 'project_slugs_pkey';

const summaryColumns = {
  id: projects.id,
  slug: projects.slug,
  name: projects.name,
  ai: projects.aiEnabled,
  membersConnect: projects.membersConnect,
  tidyBy: projects.tidyBy,
  deletedAt: projects.deletedAt,
  role: projectMembers.role,
  memberCount: sql<number>`(
    select count(*)::int from ${projectMembers} as counted where counted.project_id = ${projects.id}
  )`,
};

type SummaryRow = Omit<ProjectSummary, 'purgeAt'> & { deletedAt: Date | null };

const toSummary = ({ deletedAt, ...row }: SummaryRow): ProjectSummary => ({
  ...row,
  purgeAt: deletedAt
    ? new Date(deletedAt.getTime() + PROJECT_RETENTION_DAYS * DAY).toISOString()
    : null,
});

/** 参加しているプロジェクト。削除済みは、元に戻せる所有者にだけ見せる。 */
export async function listProjects(db: Queryable, userId: string): Promise<ProjectSummary[]> {
  const rows = await db
    .select(summaryColumns)
    .from(projects)
    .innerJoin(projectMembers, eq(projectMembers.projectId, projects.id))
    .where(
      and(
        eq(projectMembers.userId, userId),
        or(isNull(projects.deletedAt), eq(projectMembers.role, 'owner')),
      ),
    )
    .orderBy(asc(projectMembers.joinedAt), asc(projects.id));
  return rows.map(toSummary);
}

/** プロジェクトの、いまのURLの名前。参加者かどうかは確かめない。なければundefined。 */
export async function findPlace(
  db: Queryable,
  projectId: string,
): Promise<{ slug: string; deletedAt: Date | null } | undefined> {
  const [place] = await db
    .select({ slug: projects.slug, deletedAt: projects.deletedAt })
    .from(projects)
    .where(eq(projects.id, projectId));
  return place;
}

export interface FindOptions {
  /** 削除済みも対象にする。元に戻すときだけ使う。 */
  includeDeleted?: boolean;
}

/**
 * 参加者でなければ「見つからない」になる。プロジェクトを触る処理は必ずここを通す。
 * 前のURLの名前でも見つかる。今の名前は、返した `slug` に入っている。
 */
export async function getProject(
  db: Queryable,
  userId: string,
  slug: string,
  { includeDeleted = false }: FindOptions = {},
): Promise<ProjectSummary> {
  const [row] = await db
    .select(summaryColumns)
    .from(projectSlugs)
    .innerJoin(projects, eq(projects.id, projectSlugs.projectId))
    .innerJoin(
      projectMembers,
      and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, userId)),
    )
    .innerJoin(users, and(eq(users.id, projectMembers.userId), isNull(users.disabledAt)))
    .where(eq(projectSlugs.slug, slug));
  if (!row || (row.deletedAt && !(includeDeleted && row.role === 'owner'))) throw projectNotFound();
  return toSummary(row);
}

/**
 * プロジェクトそのものか、参加している人を変える前に呼ぶ。変えるのは、1つずつ順になる。
 * 待っている間に自分が外されたかもしれないので、鍵を取ってから権限を見直す。
 * ノートを書き換えている人（access.ts）も、鍵を取っている間は待つ。
 */
export async function lockProject(
  tx: Queryable,
  userId: string,
  slug: string,
  options: FindOptions = {},
): Promise<ProjectSummary> {
  const { id } = await getProject(tx, userId, slug, options);
  await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, id)).for('update');
  return getProject(tx, userId, slug, options);
}

export function requireOwner(project: ProjectSummary): void {
  if (project.role !== 'owner') {
    throw new AppError('forbidden', 'この操作ができるのは、プロジェクトの所有者だけです');
  }
}

export async function createProject(
  db: Database,
  userId: string,
  name: string,
): Promise<ProjectSummary> {
  const [preferred, ...fallbacks] = slugCandidates(name);
  for (const slug of [preferred, ...fallbacks]) {
    try {
      return await db.transaction(async (tx) => {
        const [project] = await tx
          .insert(projects)
          .values({ name, slug, createdBy: userId })
          .returning();
        if (!project) throw new Error('プロジェクトを作成できませんでした');
        await tx.insert(projectSlugs).values({ slug, projectId: project.id });
        await tx.insert(projectMembers).values({ projectId: project.id, userId, role: 'owner' });
        return {
          id: project.id,
          slug,
          name,
          role: 'owner',
          memberCount: 1,
          ai: true,
          membersConnect: false,
          tidyBy: null,
          purgeAt: null,
        };
      });
    } catch (error) {
      if (!isUniqueViolation(error, SLUG_CONSTRAINT)) throw error;
    }
  }
  throw new Error('空いているURL用の名前が見つかりませんでした');
}

/** 名前からURLの名前を作る。日本語などで作れなければ、ランダムな英数字にする。 */
function slugCandidates(name: string): [string, ...string[]] {
  const base = name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_]+/g, '-');
  const usable = slugSchema.safeParse(base).success;
  return usable
    ? [base, `${base.slice(0, 25).replace(/-+$/, '')}-${randomLetters(6)}`, randomLetters(10)]
    : [randomLetters(10), randomLetters(10), randomLetters(10)];
}

export async function updateProject(
  db: Database,
  userId: string,
  slug: string,
  changes: z.infer<typeof updateProjectSchema>,
): Promise<ProjectSummary> {
  return db.transaction(async (tx) => {
    const project = await lockProject(tx, userId, slug);
    requireOwner(project);
    const { name = project.name, slug: nextSlug = project.slug, ai = project.ai, tidies } = changes;
    const { membersConnect = project.membersConnect } = changes;
    // オンのまま送り直しても、費用を引かれる人は変わらない。
    const tidyBy = tidies === false ? null : (project.tidyBy ?? (tidies ? userId : null));
    await tx
      .update(projects)
      .set({ name, slug: nextSlug, aiEnabled: ai, membersConnect, tidyBy })
      .where(eq(projects.id, project.id));
    if (nextSlug !== project.slug) {
      await holdSlug(tx, project.id, nextSlug);
      await openSlug(tx, project);
    }
    return { ...project, name, slug: nextSlug, ai, membersConnect, tidyBy };
  });
}

/** URLの名前を、このプロジェクトのものにする。前に使っていた名前なら、そのまま使える。 */
async function holdSlug(tx: Queryable, projectId: string, slug: string): Promise<void> {
  await tx.insert(projectSlugs).values({ slug, projectId }).onConflictDoNothing();
  const [holder] = await tx
    .select({ projectId: projectSlugs.projectId })
    .from(projectSlugs)
    .where(eq(projectSlugs.slug, slug));
  if (holder?.projectId !== projectId) {
    throw new AppError('slug_taken', 'このURL用の名前は、ほかのプロジェクトで使われています');
  }
  const [held] = await tx
    .select({ count: count() })
    .from(projectSlugs)
    .where(eq(projectSlugs.projectId, projectId));
  if (held && held.count > PROJECT_SLUGS_MAX) {
    throw new AppError(
      'bad_request',
      `使えるURL用の名前は、以前のものも含めて${PROJECT_SLUGS_MAX}個までです。以前使った名前には変更できます`,
    );
  }
}

/** 公開中のノートがあれば、前のURLの名前を、参加していない人も今のURLへ移れるようにする。 */
async function openSlug(tx: Queryable, { id, slug }: ProjectSummary): Promise<void> {
  const published = tx
    .select({ id: notes.id })
    .from(notes)
    .where(and(eq(notes.projectId, id), isNotNull(notes.publishedAt), isNull(notes.deletedAt)));
  await tx
    .update(projectSlugs)
    .set({ isPublic: true })
    .where(and(eq(projectSlugs.slug, slug), exists(published)));
}

export async function deleteProject(db: Queryable, userId: string, slug: string): Promise<void> {
  await db.transaction(async (tx) => {
    const project = await lockProject(tx, userId, slug);
    requireOwner(project);
    await tx.update(projects).set({ deletedAt: new Date() }).where(eq(projects.id, project.id));
    await publish(tx, { type: 'access', projectId: project.id });
  });
}

export async function restoreProject(
  db: Queryable,
  userId: string,
  slug: string,
): Promise<ProjectSummary> {
  return db.transaction(async (tx) => {
    const project = await lockProject(tx, userId, slug, { includeDeleted: true });
    requireOwner(project);
    await tx.update(projects).set({ deletedAt: null }).where(eq(projects.id, project.id));
    return { ...project, purgeAt: null };
  });
}
