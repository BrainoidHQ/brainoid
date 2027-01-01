import type { Withdrawal } from '@brainoid/contract';
import { forgetUploader, removeProjectFiles } from '@brainoid/drive';
import { and, asc, eq, gte, inArray, or, type SQL, sql } from 'drizzle-orm';
import { active, monthStart, payerHash, usageStart } from '../ai/runs.ts';
import { publish } from '../bus.ts';
import type { Database, Queryable } from '../db/client.ts';
import {
  agentRuns,
  projectMembers,
  projects,
  rewrites,
  users,
  withdrawnCosts,
} from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { keepWriting } from '../limits/writing.ts';
import { endPayment } from '../plans/payments.ts';
import { paymentOf } from '../plans/plans.ts';
import type { Card } from '../plans/stripe.ts';
import { retireUsernames } from './usernames.ts';
import { holdUser, requireFreshSignIn } from './users.ts';
import type { Identity } from './verify.ts';

/**
 * 退会。その人の情報と、その人だけのものを、すぐに消す。元には戻せない。
 *
 * 共同のノートに書いた文章は、ほかの人のものでもあるので残し、誰が書いたかだけをわからなくする。
 * ログインの記録（Identity Platform）は、ほかの製品と共用なので、ここでは消さない。
 */

/** ノートの多いプロジェクトを消すと、ふだんの問い合わせより長くかかる。APIが打ち切られる30秒より短くする。 */
const TIME_LIMIT = '25s';

export async function previewWithdrawal(db: Queryable, userId: string): Promise<Withdrawal> {
  const { vanishing, blocking } = await sortOwned(db, userId);
  const toShown = ({ slug, name }: Owned) => ({ slug, name });
  const { payment } = await paymentOf(db, userId);
  return {
    vanishing: vanishing.map(toShown),
    blocking: blocking.map(toShown),
    isPaying: payment !== null,
  };
}

export async function withdraw(
  db: Database,
  card: Card | null,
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
    await keepCosts(tx, userId, isVanishing);
    await tx.delete(projects).where(isVanishing);
    await removeProjectFiles(
      tx,
      vanishing.map(({ id }) => id),
    );
    await forgetUploader(tx, userId);
    await retireUsernames(tx, userId);
    // 取り消せないので、ほかのことが済んでから頼む。止められなければ、退会そのものをやめる。
    await endPayment(tx, card, userId);
    await tx.delete(users).where(eq(users.id, userId));
    for (const { id } of joined) await publish(tx, { type: 'access', projectId: id });
    return leaving;
  });
  await keepWriting(db, user);
}

/**
 * 今月のAIの費用を、だれのものかがすぐにはわからない形で残す。残さないと、退会と登録を繰り返すだけで、
 * 1人の上限も、全体の上限も、なくなってしまう。一緒に消えるプロジェクトで、ほかの人が使った分も残す。
 * カードで払っている人の分には、先月の分も入る。全体の合計は、その分だけ多めに数える。
 */
async function keepCosts(tx: Queryable, userId: string, isVanishing: SQL): Promise<void> {
  const isErased = inArray(
    agentRuns.projectId,
    tx.select({ id: projects.id }).from(projects).where(isVanishing),
  );
  // 退会すると支払いも終わるので、登録し直しても、数えるのは月の初めから。
  const start = sql`case when ${users.id} = ${userId} then ${monthStart} else ${usageStart(users.id)} end`;
  const spent = await tx
    .select({
      payerHash: sql<string>`${payerHash}`,
      isErased: sql<boolean>`${isErased}`.as('is_erased'),
      cost: sql`sum(${agentRuns.cost})`.mapWith(Number),
    })
    .from(agentRuns)
    .innerJoin(users, eq(users.id, agentRuns.payerId))
    .where(and(gte(agentRuns.createdAt, start), or(eq(agentRuns.payerId, userId), isErased)))
    .groupBy(users.id, sql`is_erased`);
  const rows = spent.filter(({ cost }) => cost > 0);
  if (rows.length) await tx.insert(withdrawnCosts).values(rows);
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
