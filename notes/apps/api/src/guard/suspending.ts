import { and, gt, isNotNull, sql } from 'drizzle-orm';
import { disable, holdPerson } from '../auth/people.ts';
import { type Administration, isAdmin } from '../auth/users.ts';
import type { Database } from '../db/client.ts';
import { users } from '../db/schema.ts';
import { Meter } from '../limits/meter.ts';
import { alarm } from './alarms.ts';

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

const REASON = `とても多くの操作が、長い間続きました。止めてから${SUSPENDED_HOURS}時間で、自動で元に戻ります。心当たりがなければ、問い合わせてください`;
const told = new Meter({ burst: 1, perSecond: 1 / (24 * 3600) });

export async function suspend(db: Database, policy: Administration, userId: string): Promise<void> {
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
    await disable(tx, userId, REASON, new Date(Date.now() + SUSPENDED_HOURS * 3600_000));
    return 'suspended';
  });
  if (result === 'suspended') {
    alarm(
      'suspended',
      `上限に届き続けた人の利用を、自動で${SUSPENDED_HOURS}時間止めました。何もしなくて大丈夫です。間違いなら、管理画面の「利用者」の「止めている人」で、元に戻してください（番号：${userId}）`,
      { userId },
    );
  }
  if (result === 'too-many' && told.take('') === 0) {
    alarm(
      'suspended',
      `上限に届き続ける人が、1日に${SUSPENDED_PER_DAY}人を超えたので、自動で止めるのをやめています。こちらの不具合で、ふつうの人が断られているかもしれません。管理画面の「利用者」を「上限に届いた時間」の順に並べて、確かめてください`,
      { userId },
    );
  }
}
