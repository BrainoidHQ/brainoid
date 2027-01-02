import type { Withdrawal } from '@brainoid/account-contract';
import {
  balancesOf,
  type Cashier,
  depositsOf,
  eraseUser,
  holdUser,
  type Identity,
  keepWriting,
  requireFreshSignIn,
  showPlus,
} from '@brainoid/account-core';
import { leaveProjects, sortOwned } from '@brainoid/notes-core';
import type { Database, Queryable } from '@brainoid/shared-server';
import { sql } from 'drizzle-orm';

/**
 * 退会。その人の情報と、その人だけのものを、すぐに消す。元には戻せない。
 *
 * 共同のノートに書いた文章は、ほかの人のものでもあるので残し、誰が書いたかだけをわからなくする。
 * どの端末のログインも、外部のアプリとの連携も切る。Identity Platformにある記録は残るが、それだけでは、登録したことにならない。
 */

/** ノートの多いプロジェクトを消すと、ふだんの問い合わせより長くかかる。APIが打ち切られる30秒より短くする。 */
const TIME_LIMIT = '25s';

export async function previewWithdrawal(db: Queryable, userId: string): Promise<Withdrawal> {
  const { vanishing, blocking } = await sortOwned(db, userId);
  const plus = await showPlus(db, userId);
  const deposits = await depositsOf(db, userId);
  const toShown = ({ slug, name }: { slug: string; name: string }) => ({ slug, name });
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
    // 確かめてから消すまでの間に、新しく作ったりしないようにする。
    // 利用を止められた人は、退会できない。登録し直せば、また使えてしまう。
    const leaving = await holdUser(tx, userId, 'update');
    await leaveProjects(tx, userId);
    await eraseUser(tx, cashier, identity, userId);
    return leaving;
  });
  await keepWriting(db, user);
}
