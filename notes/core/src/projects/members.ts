import { usernamesOf, users } from '@brainoid/account-core';
import type { Member, Role } from '@brainoid/notes-contract';
import type { Database, Queryable } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import { and, asc, count, eq, notExists } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { publish } from '../bus.ts';
import { handOverProjectFiles } from '../files/images.ts';
import { projectMembers, projects } from '../schema.ts';
import { revokeInvitesBy } from './invites.ts';
import { projectNotFound } from './missing.ts';
import { getProject, lockProject, requireOwner } from './projects.ts';

export async function listMembers(db: Queryable, userId: string, slug: string): Promise<Member[]> {
  const project = await getProject(db, userId, slug);
  const viewer = alias(projectMembers, 'viewer');
  const rows = await db
    .select({
      // メールアドレスを見せるかは、一覧と同時に読んだ権限で決める。先に読むと、その間に外された人にも見せてしまう。
      viewerRole: viewer.role,
      userId: users.id,
      displayName: users.displayName,
      email: users.email,
      photoUrl: users.photoUrl,
      role: projectMembers.role,
      joinedAt: projectMembers.joinedAt,
    })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .innerJoin(
      viewer,
      and(eq(viewer.projectId, projectMembers.projectId), eq(viewer.userId, userId)),
    )
    .where(eq(projectMembers.projectId, project.id))
    .orderBy(asc(projectMembers.joinedAt), asc(users.id));
  if (!rows.length) throw projectNotFound();
  const icons = await usernamesOf(
    db,
    rows.map((row) => row.userId),
  );
  return rows.map(({ viewerRole, ...row }) => ({
    ...row,
    usernames: icons.get(row.userId) ?? [],
    email: viewerRole === 'owner' || row.userId === userId ? row.email : null,
    joinedAt: row.joinedAt.toISOString(),
  }));
}

export async function changeRole(
  db: Database,
  userId: string,
  slug: string,
  targetId: string,
  role: Role,
): Promise<void> {
  await changeMembership(db, userId, slug, targetId, async (tx, where, project) => {
    requireOwner(project);
    await tx.update(projectMembers).set({ role }).where(where);
    if (role !== 'owner') await revokeInvitesBy(tx, project, targetId);
  });
}

/** 所有者は誰でも外せる。参加者は自分だけ抜けられる。 */
export async function removeMember(
  db: Database,
  userId: string,
  slug: string,
  targetId: string,
): Promise<void> {
  await changeMembership(db, userId, slug, targetId, async (tx, where, project) => {
    if (targetId !== userId) requireOwner(project);
    await tx.delete(projectMembers).where(where);
    await revokeInvitesBy(tx, project, targetId);
    await handOverProjectFiles(tx, targetId, [project.id]);
  });
}

/** 自動で整える費用を引かれる人が、所有者でなくなったら、そこで止める。 */
async function stopTidyingBy(tx: Queryable, projectId: string, userId: string): Promise<void> {
  const isOwner = tx
    .select({ role: projectMembers.role })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, userId),
        eq(projectMembers.role, 'owner'),
      ),
    );
  await tx
    .update(projects)
    .set({ tidyBy: null })
    .where(and(eq(projects.id, projectId), eq(projects.tidyBy, userId), notExists(isOwner)));
}

type Change = (
  tx: Queryable,
  where: ReturnType<typeof and>,
  project: Awaited<ReturnType<typeof getProject>>,
) => Promise<void>;

/**
 * 参加者の変更を1つずつ順に行い、所有者がいなくなる変更を取り消す。
 * 2人の所有者が同時に抜けても、プロジェクトが持ち主を失わない。
 */
async function changeMembership(
  db: Database,
  userId: string,
  slug: string,
  targetId: string,
  change: Change,
): Promise<void> {
  await db.transaction(async (tx) => {
    const project = await lockProject(tx, userId, slug);
    const { id } = project;

    const where = and(eq(projectMembers.projectId, id), eq(projectMembers.userId, targetId));
    const [target] = await tx.select().from(projectMembers).where(where);
    if (!target) throw new AppError('not_found', 'この人はプロジェクトに参加していません');

    await change(tx, where, project);
    await stopTidyingBy(tx, id, targetId);

    const [owners] = await tx
      .select({ count: count() })
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, id), eq(projectMembers.role, 'owner')));
    if (!owners?.count) {
      throw new AppError(
        'last_owner',
        '所有者が1人もいなくなります。先にほかの人を所有者にしてください',
      );
    }
    await publish(tx, { type: 'access', projectId: id });
  });
}
