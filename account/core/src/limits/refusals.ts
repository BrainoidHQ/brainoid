import type { Database } from '@brainoid/shared-server';
import { alarm, log, Meter } from '@brainoid/shared-server';
import { eq, type SQL, sql } from 'drizzle-orm';
import type { Administration } from '../env.ts';
import { SUSPEND_AFTER_MINUTES, suspend } from '../guard/suspending.ts';
import type { StopWork } from '../people/people.ts';
import { dailyRefusals, users } from '../people/schema.ts';
import { today } from './writing.ts';

/**
 * 断った相手。ログインの番号か、利用者の番号で見分ける。
 * outsideは、外部のAIが、この人の代わりに呼んだもの。本人のしたことではなく、本人には見えないので、分けて記録する。
 */
type Who = { uid: string; outside?: true } | { userId: string };

/**
 * 断った相手の記録。運営する人が、だれが多く使っているかを調べられるようにする。
 * 断るたびに残すと、それだけで費用がかかるので、1人につき1分に1つまでにする。
 */
export class Refusals {
  private readonly db: Database;
  private readonly policy: Administration;
  private readonly stopWork: StopWork;
  private readonly recorded = new Meter({ burst: 1, perSecond: 1 / 60 });
  private readonly all = new Meter({ burst: 1_000, perSecond: 1 });
  private readonly alarms = new Meter({ burst: 1, perSecond: 1 / 3600 });

  constructor(db: Database, policy: Administration, stopWork: StopWork) {
    this.db = db;
    this.policy = policy;
    this.stopWork = stopWork;
  }

  /** ログインしていない相手なら、whoはnull。どこから来たかは残さない。 */
  add(who: Who | null): void {
    if (who && this.recorded.take(JSON.stringify(who)) === 0) {
      log.warn(who, '利用上限を超えた操作を拒否しました');
      // 外部のAIが働きすぎても、本人の利用は止めない。断るだけで、ほかの人は守れる。
      if (!('outside' in who)) this.count(who);
    }
    if (this.all.take('') > 0 && this.alarms.take('') === 0) {
      alarm(
        'attack',
        '拒否した操作の数が急増しています。大量のアクセスを受けている可能性があります。利用者と回線ごとに制限しているため、サイトが開ける場合は対応不要です',
        { sign: 'flood' },
      );
    }
  }

  /** 断る返事を、数え終わるまで待たせない。 */
  private count(who: Who): void {
    this.record('uid' in who ? eq(users.authUid, who.uid) : eq(users.id, who.userId)).catch(
      (err: unknown) => log.warn({ err }, '拒否した時間を記録できませんでした'),
    );
  }

  private async record(who: SQL): Promise<void> {
    const counted = await recordRefusal(this.db, who);
    // ちょうどその分に届いたときだけ止める。運営する人が元に戻した人を、その日のうちに、また止めない。
    if (counted?.minutes === SUSPEND_AFTER_MINUTES) {
      await suspend(this.db, this.policy, this.stopWork, counted.userId);
    }
  }
}

/** まだ登録していない人なら、何も残さない。 */
async function recordRefusal(
  db: Database,
  who: SQL,
): Promise<{ userId: string; minutes: number } | undefined> {
  const [counted] = await db
    .insert(dailyRefusals)
    .select(
      db
        .select({ userId: users.id, day: sql`${today}`.as('day'), minutes: sql`1`.as('minutes') })
        .from(users)
        .where(who),
    )
    .onConflictDoUpdate({
      target: [dailyRefusals.userId, dailyRefusals.day],
      set: { minutes: sql`${dailyRefusals.minutes} + 1` },
    })
    .returning({ userId: dailyRefusals.userId, minutes: dailyRefusals.minutes });
  return counted;
}
