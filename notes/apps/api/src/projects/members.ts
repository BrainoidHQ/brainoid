import type { Member, Role } from '@brainoid/contract';
import { and, asc, count, eq } from 'drizzle-orm';
import { usernamesOf } from '../auth/usernames.ts';
import { publish } from '../bus.ts';
import type { Database, Queryable } from '../db/client.ts';
import { projectMembers, projects, users } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { getProject, requireOwner } from './projects.ts';

export async function listMembers(db: Queryable, userId: string, slug: string): Promise<Member[]> {
  const project = await getProject(db, userId, slug);
  const rows = await db
    .select({
      userId: users.id,
      displayName: users.displayName,
      email: users.email,
      photoUrl: users.photoUrl,
      role: projectMembers.role,
      joinedAt: projectMembers.joinedAt,
    })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(eq(projectMembers.projectId, project.id))
    .orderBy(asc(projectMembers.joinedAt), asc(users.id));
  const icons = await usernamesOf(
    db,
    rows.map((row) => row.userId),
  );
  return rows.map((row) => ({
    ...row,
    usernames: icons.get(row.userId) ?? [],
    email: project.role === 'owner' || row.userId === userId ? row.email : null,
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
  });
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
    const { id } = await getProject(tx, userId, slug);
    await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, id)).for('update');
    // 待っている間に自分が外されたかもしれないので、鍵を取ってから権限を見直す。
    const project = await getProject(tx, userId, slug);

    const where = and(eq(projectMembers.projectId, id), eq(projectMembers.userId, targetId));
    const [target] = await tx.select().from(projectMembers).where(where);
    if (!target) throw new AppError('not_found', 'この人は、プロジェクトに参加していません');

    await change(tx, where, project);

    const [owners] = await tx
      .select({ count: count() })
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, id), eq(projectMembers.role, 'owner')));
    if (!owners?.count) {
      throw new AppError(
        'last_owner',
        '所有者が1人もいなくなります。先に、ほかの人を所有者にしてください',
      );
    }
    await publish(tx, { type: 'access', projectId: id });
  });
}
