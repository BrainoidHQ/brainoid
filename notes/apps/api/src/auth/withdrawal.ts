import {
  balancesOf,
  type Cashier,
  closeAccount,
  depositsOf,
  endAllConnections,
  endAllLogins,
  endPayment,
  type Identity,
  showPlus,
} from '@brainoid/account';
import type { Withdrawal } from '@brainoid/contract';
import { removeProjectFiles } from '@brainoid/drive';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { active } from '../ai/runs.ts';
import { publish } from '../bus.ts';
import type { Database, Queryable } from '../db/client.ts';
import { agentRuns, projectMembers, projects, rewrites, users } from '../db/schema.ts';
import { handOverProjectFiles } from '../files/files.ts';
import { AppError } from '../http/errors.ts';
import { keepWriting } from '../limits/writing.ts';
import { cutLogins } from './signing-out.ts';
import { retireUsernames } from './usernames.ts';
import { holdUser, requireFreshSignIn } from './users.ts';

/**
 * 退会。その人の情報と、その人だけのものを、すぐに消す。元には戻せない。
 *
 * 共同のノートに書いた文章は、ほかの人のものでもあるので残し、誰が書いたかだけをわからなくする。
 * どの端末のログインも、外のアプリとのつながりも切る。Identity Platformにある記録は残るが、それだけでは、登録したことにならない。
 */

/** ノートの多いプロジェクトを消すと、ふだんの問い合わせより長くかかる。APIが打ち切られる30秒より短くする。 */
const TIME_LIMIT = '25s';

export async function previewWithdrawal(db: Queryable, userId: string): Promise<Withdrawal> {
  const { vanishing, blocking } = await sortOwned(db, userId);
  const plus = await showPlus(db, userId);
  const deposits = await depositsOf(db, userId);
  const toShown = ({ slug, name }: Owned) => ({ slug, name });
  return {
    vanishing: vanishing.map(toShown),
    blocking: blocking.map(toShown),
    balanceYen: (await balancesOf(db, [userId])).get(userId) ?? 0,
    returnedYen: deposits.reduce((sum, { yen }) => sum + yen, 0),
    plusUntil: plus.endsAt,
    isPaying: plus.payment !== null && plus.payment.state !== 'canceling',
  };
}

export async function withdraw(
  db: Database,
  cashier: Cashier | null,
  identity: Identity,
  userId: string,
): Promise<void> {
  requireFreshSignIn(identity);
  const user = await db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('statement_timeout', ${TIME_LIMIT}, true)`);
    // 確かめてから消すまでの間に、新しく作ったり、誰かが参加したり、所有者が抜けたりしないようにする。
    // 利用を止められた人は、退会できない。登録し直せば、また使えてしまう。
    const leaving = await holdUser(tx, userId, 'update');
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
        `${names}の所有者が、あなただけです。先に、ほかの人を所有者にするか、プロジェクトを削除してください`,
      );
    }

    // 変更案は、頼んだ人にだけ見せるもの。会話は、下で人と一緒に消える。
    const own = eq(agentRuns.userId, userId);
    await tx
      .delete(rewrites)
      .where(inArray(rewrites.runId, tx.select({ id: agentRuns.id }).from(agentRuns).where(own)));
    await tx.update(agentRuns).set({ stopRequested: true }).where(and(own, active));

    const isVanishing = inArray(
      projects.id,
      vanishing.map(({ id }) => id),
    );
    await tx.delete(projects).where(isVanishing);
    await removeProjectFiles(
      tx,
      vanishing.map(({ id }) => id),
    );
    const gone = new Set(vanishing.map(({ id }) => id));
    await handOverProjectFiles(
      tx,
      userId,
      joined.flatMap(({ id }) => (gone.has(id) ? [] : [id])),
    );
    await retireUsernames(tx, userId);
    await tx.delete(users).where(eq(users.id, userId));
    await cutLogins(tx, (inner) => endAllLogins(inner, identity.uid));
    await endAllConnections(tx, identity.uid);
    // 取り消せないので、ほかのことが済んでから頼む。止められなければ、退会そのものをやめる。
    await endPayment(tx, cashier, userId);
    // 増減の記録は、だれのものかがすぐにはわからない形で残る。登録し直しても、お試しを2度は渡さない。
    await closeAccount(tx, userId);
    for (const { id } of joined) await publish(tx, { type: 'access', projectId: id });
    return leaving;
  });
  await keepWriting(db, user);
}

type Owned = { id: string; slug: string; name: string };

/** 自分だけが所有者のプロジェクトを、一緒に消すものと、先に片付けてもらうものに分ける。 */
async function sortOwned(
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
