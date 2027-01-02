import {
  CONNECTIONS_MAX,
  type ConnectableProject,
  type Connection,
} from '@brainoid/account-contract';
import {
  findConnections,
  listConnections,
  type OpenConnection,
  purgeConnections,
  toApp,
  users,
} from '@brainoid/account-core';
import type { ProjectConnection, ProjectSummary } from '@brainoid/notes-contract';
import type { Database, Queryable } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { listProjects } from '../projects/projects.ts';
import { connectedProjects, projectMembers } from '../schema.ts';

/**
 * 外部のAI（ClaudeやChatGPTなど）に、どのプロジェクトを見せるか。
 *
 * つながりそのものはAccountにあり、ここには、その番号と、本人が選んだプロジェクトだけを置く。
 * 見せてよいかは、選んだときだけでなく、読まれるたびに確かめる。プロジェクトから抜けた、所有者でなくなった、
 * AIをオフにした、のどれでも、次に呼ばれたときから読めなくなる。
 */

/** 外部のAIにつなげない理由。つなげるならnull。 */
function blockOf(project: ProjectSummary): ConnectableProject['blocked'] {
  if (!project.ai) return 'ai_off';
  // ほかの人が書いた文章も外へ送られるので、所有者が決める。
  if (project.role !== 'owner' && !project.membersConnect) return 'owners_only';
  return null;
}

const listOpen = async (db: Queryable, userId: string): Promise<ProjectSummary[]> =>
  (await listProjects(db, userId)).filter(({ purgeAt }) => purgeAt === null);

export async function listConnectable(
  db: Queryable,
  userId: string,
): Promise<ConnectableProject[]> {
  return (await listOpen(db, userId)).map((project) => ({
    id: project.id,
    name: project.name,
    isShared: project.memberCount > 1,
    blocked: blockOf(project),
  }));
}

/** つながりに、見せるプロジェクトを決める。前に選んだものは、いまは見せられなくても、選んだままにしておける。 */
export async function showProjects(
  db: Queryable,
  userId: string,
  connectionId: string,
  projectIds: readonly string[],
): Promise<void> {
  await db.transaction(async (tx) => {
    const isOfConnection = eq(connectedProjects.connectionId, connectionId);
    const before = await tx.delete(connectedProjects).where(isOfConnection).returning();
    const chosen = new Set(before.map(({ projectId }) => projectId));
    const projects = new Map((await listConnectable(tx, userId)).map((one) => [one.id, one]));
    const ids = [...new Set(projectIds)];
    for (const id of ids) {
      const project = projects.get(id);
      if (!project || (project.blocked && !chosen.has(id))) {
        throw new AppError(
          'forbidden',
          '連携できないプロジェクトが選択されています。画面を再読み込みして、選択し直してください',
        );
      }
    }
    await tx
      .insert(connectedProjects)
      .values(ids.map((projectId) => ({ connectionId, projectId, userId })));
  });
}

/** 外部のAIが、いま読んでよいプロジェクト。 */
export async function listShown(
  db: Queryable,
  userId: string,
  connectionId: string,
): Promise<ProjectSummary[]> {
  const rows = await db
    .select({ id: connectedProjects.projectId })
    .from(connectedProjects)
    .where(
      and(eq(connectedProjects.connectionId, connectionId), eq(connectedProjects.userId, userId)),
    );
  const chosen = new Set(rows.map(({ id }) => id));
  return (await listOpen(db, userId)).filter(
    (project) => chosen.has(project.id) && blockOf(project) === null,
  );
}

const toConnection = (
  { id, name, host, createdAt, seenAt }: OpenConnection,
  projectIds: string[],
): Connection => ({
  id,
  app: toApp(name, host),
  connectedAt: createdAt.toISOString(),
  seenAt: seenAt.toISOString(),
  projectIds,
});

/** 本人がつないでいるアプリと、それぞれに見せているプロジェクト。 */
export async function listOwnConnections(db: Queryable, uid: string): Promise<Connection[]> {
  const connections = await listConnections(db, uid, 'notes');
  if (!connections.length) return [];
  const rows = await db
    .select()
    .from(connectedProjects)
    .where(
      inArray(
        connectedProjects.connectionId,
        connections.map(({ id }) => id),
      ),
    );
  return connections.map((connection) =>
    toConnection(
      connection,
      rows.flatMap((row) => (row.connectionId === connection.id ? [row.projectId] : [])),
    ),
  );
}

/** 本人のつながりであることを確かめる。 */
export async function requireOwnConnection(db: Queryable, uid: string, id: string): Promise<void> {
  const [connection] = await findConnections(db, [id]);
  if (connection?.uid !== uid) {
    throw new AppError('not_found', 'このアプリとの連携は、すでに解除されています');
  }
}

export async function requireRoomForConnection(db: Queryable, uid: string): Promise<void> {
  if ((await listConnections(db, uid, 'notes')).length < CONNECTIONS_MAX) return;
  throw new AppError(
    'forbidden',
    `連携できるアプリは${CONNECTIONS_MAX}個までです。使っていないアプリの連携を、アカウントの画面で解除してください`,
  );
}

/** このプロジェクトのノートを、いま読めるアプリ。自分の書いたものがどこへ送られるかを、参加者みんなが見られる。 */
export async function listProjectConnections(
  db: Queryable,
  project: ProjectSummary,
): Promise<ProjectConnection[]> {
  if (!project.ai) return [];
  const rows = await db
    .select({
      id: connectedProjects.connectionId,
      userId: users.id,
      displayName: users.displayName,
      role: projectMembers.role,
      disabledAt: users.disabledAt,
    })
    .from(connectedProjects)
    .innerJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, connectedProjects.projectId),
        eq(projectMembers.userId, connectedProjects.userId),
      ),
    )
    .innerJoin(users, eq(users.id, connectedProjects.userId))
    .where(eq(connectedProjects.projectId, project.id))
    .orderBy(asc(connectedProjects.createdAt), asc(connectedProjects.connectionId));
  const found = await findConnections(
    db,
    rows.map(({ id }) => id),
  );
  const connections = new Map(found.map((one) => [one.id, one]));
  return rows.flatMap(({ role, disabledAt, ...row }) => {
    const connection = connections.get(row.id);
    if (!connection || disabledAt || blockOf({ ...project, role })) return [];
    const { name: appName, host } = toApp(connection.name, connection.host);
    return [{ ...row, appName, host, seenAt: connection.seenAt.toISOString() }];
  });
}

/** 切れたつながりと、それに見せていたプロジェクトの記録を消す。1日1回の掃除から呼ぶ。 */
export async function purgeConnected(db: Database, now: Date): Promise<number> {
  const count = await purgeConnections(db, now);
  const rows = await db
    .selectDistinct({ id: connectedProjects.connectionId })
    .from(connectedProjects);
  const ids = rows.map(({ id }) => id);
  const alive = new Set((await findConnections(db, ids)).map(({ id }) => id));
  const ended = ids.filter((id) => !alive.has(id));
  if (ended.length) {
    await db.delete(connectedProjects).where(inArray(connectedProjects.connectionId, ended));
  }
  return count;
}
