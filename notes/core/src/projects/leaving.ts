import { removeProjectFiles } from '@brainoid/drive-core';
import type { Queryable } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { active } from '../ai/runs.ts';
import { publish } from '../bus.ts';
import { handOverProjectFiles } from '../files/images.ts';
import { agentRuns, projectMembers, projects, rewrites } from '../schema.ts';

/**
 * 退会する人の、ノートの側の片付け。その人だけのプロジェクトは、一緒に消す。
 * 共同のノートに書いた文章は、ほかの人のものでもあるので残し、誰が書いたかだけをわからなくする。
 */

/** 退会の取引の中で、利用者を消す前に呼ぶ。自分だけが所有者の、共同のプロジェクトがあれば断る。 */
export async function leaveProjects(tx: Queryable, userId: string): Promise<void> {
  // 確かめてから消すまでの間に、誰かが参加したり、所有者が抜けたりしないようにする。
  const joined = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(
      inArray(
        projects.id,
        tx
          .select({ id: projectMembers.projectId })
          .from(projectMembers)
          .where(eq(projectMembers.userId, userId)),
      ),
    )
    .orderBy(asc(projects.id))
    .for('update');

  const { vanishing, blocking } = await sortOwned(tx, userId);
  if (blocking.length) {
    const names = blocking.map(({ name }) => `「${name}」`).join('');
    throw new AppError(
      'last_owner',
      `${names}の所有者はあなただけです。先に、ほかの人を所有者にするか、プロジェクトを削除してください`,
    );
  }

  // 変更案は、頼んだ人にだけ見せるもの。会話は、あとで人と一緒に消える。
  const own = eq(agentRuns.userId, userId);
  await tx
    .delete(rewrites)
    .where(inArray(rewrites.runId, tx.select({ id: agentRuns.id }).from(agentRuns).where(own)));
  await tx.update(agentRuns).set({ stopRequested: true }).where(and(own, active));

  const vanishingIds = vanishing.map(({ id }) => id);
  await tx.delete(projects).where(inArray(projects.id, vanishingIds));
  await removeProjectFiles(tx, vanishingIds);
  const gone = new Set(vanishingIds);
  await handOverProjectFiles(
    tx,
    userId,
    joined.flatMap(({ id }) => (gone.has(id) ? [] : [id])),
  );
  for (const { id } of joined) await publish(tx, { type: 'access', projectId: id });
}

type Owned = { id: string; slug: string; name: string };

/** 自分だけが所有者のプロジェクトを、一緒に消すものと、先に片付けてもらうものに分ける。 */
export async function sortOwned(
  db: Queryable,
  userId: string,
): Promise<{ vanishing: Owned[]; blocking: Owned[] }> {
  const others = sql`from ${projectMembers} as other
    where other.project_id = ${projects.id} and other.user_id <> ${userId}`;
  const rows = await db
    .select({
      id: projects.id,
      slug: projects.slug,
      name: projects.name,
      // 削除したものは、元に戻せる人がいなくなる。ほかの参加者にも、もう見えていない。
      isVanishing: sql<boolean>`${projects.deletedAt} is not null or not exists (select 1 ${others})`,
    })
    .from(projects)
    .innerJoin(projectMembers, eq(projectMembers.projectId, projects.id))
    .where(
      and(
        eq(projectMembers.userId, userId),
        eq(projectMembers.role, 'owner'),
        sql`not exists (select 1 ${others} and other.role = 'owner')`,
      ),
    )
    .orderBy(asc(projectMembers.joinedAt), asc(projects.id));
  return {
    vanishing: rows.filter((row) => row.isVanishing),
    blocking: rows.filter((row) => !row.isVanishing),
  };
}
