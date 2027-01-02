import type { Database } from '@brainoid/shared-server';
import { alarm, Meter } from '@brainoid/shared-server';
import { and, gt, isNotNull, sql } from 'drizzle-orm';
import type { Administration } from '../env.ts';
import { disable, holdPerson, type StopWork } from '../people/people.ts';
import { users } from '../people/schema.ts';
import { isAdmin } from '../people/users.ts';

/**
 * 断られ続ける人の利用を、自動で止める。運営する人が寝ていても、攻撃が朝まで続かないように。
 *
 * 間違えて止めても困らないように、24時間で元に戻し、止めたことを必ず知らせる。こちらの不具合で、
 * 全員が断られていることもあるので、1日に止めるのは数人まで。それより多ければ、止めずに知らせるだけにする。
 */

/** 1日のうち、これだけの時間（分）、上限に届いていたら止める。ふつうに使っていて、届くことはない。 */
export const SUSPEND_AFTER_MINUTES = 60;
const SUSPENDED_HOURS = 24;
const SUSPENDED_PER_DAY = 3;
const LOCK = 727_003;

const REASON = `非常に多くの操作が長時間続いたため、停止しました。${SUSPENDED_HOURS}時間後に自動で再開されます。心当たりがない場合は、お問い合わせください`;
const told = new Meter({ burst: 1, perSecond: 1 / (24 * 3600) });

export async function suspend(
  db: Database,
  policy: Administration,
  stopWork: StopWork,
  userId: string,
): Promise<void> {
  const result = await db.transaction(async (tx) => {
    // 何人かが同時に届いても、数え間違えない。
    await tx.execute(sql`select pg_advisory_xact_lock(${LOCK})`);
    const user = await holdPerson(tx, userId);
    if (user.disabledAt || isAdmin(user, policy)) return 'left';
    const count = await tx.$count(
      users,
      and(isNotNull(users.disabledUntil), gt(users.disabledAt, sql`now() - interval '1 day'`)),
    );
    if (count >= SUSPENDED_PER_DAY) return 'too-many';
    await disable(tx, stopWork, userId, REASON, new Date(Date.now() + SUSPENDED_HOURS * 3600_000));
    return 'suspended';
  });
  if (result === 'suspended') {
    alarm(
      'suspended',
      `上限に達し続けた人の利用を、自動で${SUSPENDED_HOURS}時間停止しました。対応は不要です。誤って停止された場合は、管理画面の「利用者」の「停止中の利用者」から再開してください（番号：${userId}）`,
      { userId },
    );
  }
  if (result === 'too-many' && told.take('') === 0) {
    alarm(
      'suspended',
      `上限に達し続ける人が1日に${SUSPENDED_PER_DAY}人を超えたため、自動停止を中断しています。サービス側の不具合で、通常の利用者が拒否されている可能性があります。管理画面の「利用者」を「上限に達した時間」の順に並べて確認してください`,
      { userId },
    );
  }
}
