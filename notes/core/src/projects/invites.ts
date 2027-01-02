import { createToken, hashToken, type Identity } from '@brainoid/account';
import {
  type CreatedInvite,
  INVITE_VALID_DAYS,
  type Invite,
  type InvitePreview,
  type ProjectSummary,
} from '@brainoid/contract';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { recordAgreement, requireAgreement, type TermsPolicy } from '../auth/terms.ts';
import { findUser, registerUser, type User } from '../auth/users.ts';
import type { Database, Queryable } from '../db/client.ts';
import { projectInvites, projectMembers, projects, users } from '../db/schema.ts';
import { AppError, Suspicious } from '../http/errors.ts';
import { holdAccess, withAccess } from './access.ts';
import { getProject, requireOwner } from './projects.ts';

const usable = () =>
  and(isNull(projectInvites.revokedAt), gt(projectInvites.expiresAt, new Date()));

export async function createInvite(
  db: Queryable,
  user: User,
  slug: string,
): Promise<CreatedInvite> {
  const project = await getProject(db, user.id, slug);
  requireOwner(project);
  const token = createToken();
  const expiresAt = new Date(Date.now() + INVITE_VALID_DAYS * 24 * 60 * 60 * 1000);
  const [invite] = await withAccess(db, project, user.id, async (tx, current) => {
    requireOwner(current);
    return tx
      .insert(projectInvites)
      .values({ projectId: project.id, tokenHash: hashToken(token), createdBy: user.id, expiresAt })
      .returning();
  });
  if (!invite) throw new Error('招待を作成できませんでした');
  return {
    id: invite.id,
    createdByName: user.displayName,
    createdAt: invite.createdAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    useCount: 0,
    token,
  };
}

/** 招待を作った人。いまも所有者でなければ、その招待は使えない。 */
const isByOwner = and(
  eq(projectMembers.projectId, projectInvites.projectId),
  eq(projectMembers.userId, projectInvites.createdBy),
  eq(projectMembers.role, 'owner'),
);

/** まだ使える招待だけを返す。 */
export async function listInvites(db: Queryable, userId: string, slug: string): Promise<Invite[]> {
  const project = await getProject(db, userId, slug);
  requireOwner(project);
  const rows = await db
    .select({
      id: projectInvites.id,
      createdByName: users.displayName,
      createdAt: projectInvites.createdAt,
      expiresAt: projectInvites.expiresAt,
      useCount: projectInvites.useCount,
    })
    .from(projectInvites)
    .innerJoin(users, and(eq(users.id, projectInvites.createdBy), isNull(users.disabledAt)))
    .innerJoin(projectMembers, isByOwner)
    .where(and(eq(projectInvites.projectId, project.id), usable()))
    .orderBy(desc(projectInvites.createdAt));
  return rows.map((row) => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  }));
}

export async function revokeInvite(
  db: Queryable,
  userId: string,
  slug: string,
  inviteId: string,
): Promise<void> {
  const project = await getProject(db, userId, slug);
  const revoked = await withAccess(db, project, userId, async (tx, current) => {
    requireOwner(current);
    return tx
      .update(projectInvites)
      .set({ revokedAt: new Date() })
      .where(
        and(eq(projectInvites.id, inviteId), eq(projectInvites.projectId, project.id), usable()),
      )
      .returning({ id: projectInvites.id });
  });
  if (!revoked.length) throw new AppError('not_found', 'この招待は、すでに無効になっています');
}

/** 外れたか、所有者でなくなった人の招待を、使えなくする。また所有者になっても、前のリンクは戻らない。 */
export async function revokeInvitesBy(
  tx: Queryable,
  project: ProjectSummary,
  userId: string,
): Promise<void> {
  await tx
    .update(projectInvites)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(projectInvites.projectId, project.id),
        eq(projectInvites.createdBy, userId),
        isNull(projectInvites.revokedAt),
      ),
    );
}

const invalid = () =>
  new Suspicious(
    'guessed-link',
    'invite_invalid',
    'この招待リンクは無効です。招待した人に、新しいリンクを依頼してください',
  );

async function findUsable(db: Queryable, token: string) {
  const [found] = await db
    .select({ invite: projectInvites, project: projects, invitedByName: users.displayName })
    .from(projectInvites)
    .innerJoin(projects, and(eq(projects.id, projectInvites.projectId), isNull(projects.deletedAt)))
    .innerJoin(users, and(eq(users.id, projectInvites.createdBy), isNull(users.disabledAt)))
    .innerJoin(projectMembers, isByOwner)
    .where(and(eq(projectInvites.tokenHash, hashToken(token)), usable()));
  if (!found) throw invalid();
  return found;
}

export async function previewInvite(db: Queryable, token: string): Promise<InvitePreview> {
  const { invite, project, invitedByName } = await findUsable(db, token);
  return { projectName: project.name, invitedByName, expiresAt: invite.expiresAt.toISOString() };
}

/** 招待を受ける。まだ登録していない人は、ここで利用者になる。 */
export async function acceptInvite(
  db: Database,
  policy: TermsPolicy,
  identity: Identity,
  token: string,
  agreed?: string,
): Promise<{ slug: string }> {
  return db.transaction(async (tx) => {
    const { invite, project: found } = await findUsable(tx, token);
    const known = await findUser(tx, identity); // 停止中のアカウントなら、ここで止まる
    if (!known) requireAgreement(policy, agreed);
    const user = await registerUser(tx, identity);
    await recordAgreement(tx, policy, user.id, agreed);
    // 待っている間に、招待した人が外されたり、招待が取り消されたりしていたら、参加させない。
    const project = await holdAccess(tx, found, invite.createdBy).catch((error: unknown) => {
      throw error instanceof AppError ? invalid() : error;
    });
    if (project.role !== 'owner') throw invalid();
    const joined = await tx
      .insert(projectMembers)
      .values({ projectId: project.id, userId: user.id, role: 'member' })
      .onConflictDoNothing()
      .returning();
    // すでに参加している人が開き直しただけなら、人数に数えない。
    if (joined.length) {
      const counted = await tx
        .update(projectInvites)
        .set({ useCount: sql`${projectInvites.useCount} + 1` })
        .where(and(eq(projectInvites.id, invite.id), usable()))
        .returning({ id: projectInvites.id });
      if (!counted.length) throw invalid();
    }
    return { slug: project.slug };
  });
}
