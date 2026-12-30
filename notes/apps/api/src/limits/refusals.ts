import { eq, type SQL, sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { dailyRefusals, users } from '../db/schema.ts';
import { log } from '../log.ts';
import { Meter } from './meter.ts';
import { today } from './writing.ts';

/** 断った相手。ログインの番号か、利用者の番号で見分ける。 */
type Who = { uid: string } | { userId: string };

/**
 * 断った相手の記録。運営する人が、だれが多く使っているかを調べられるようにする。
 * 断るたびに残すと、それだけで費用がかかるので、1人につき1分に1つまでにする。
 */
export class Refusals {
  private readonly db: Database;
  private readonly recorded = new Meter({ burst: 1, perSecond: 1 / 60 });
  private readonly all = new Meter({ burst: 1_000, perSecond: 1 });
  private readonly alarms = new Meter({ burst: 1, perSecond: 1 / 3600 });

  constructor(db: Database) {
    this.db = db;
  }

  /** ログインしていない相手なら、whoはnull。どこから来たかは残さない。 */
  add(who: Who | null): void {
    if (who && this.recorded.take(JSON.stringify(who)) === 0) {
      log.warn(who, '使いすぎている人を断りました');
      // 断る返事を、数え終わるまで待たせない。
      void recordRefusal(
        this.db,
        'uid' in who ? eq(users.authUid, who.uid) : eq(users.id, who.userId),
      ).catch((err: unknown) => log.warn({ err }, '断った時間を数えられませんでした'));
    }
    // ERRORで残すと、運営する人にメールが届く。
    if (this.all.take('') > 0 && this.alarms.take('') === 0) {
      log.error('断る数が、急に増えています。大量のアクセスを受けているかもしれません');
    }
  }
}

/** まだ登録していない人なら、何も残さない。 */
async function recordRefusal(db: Database, who: SQL): Promise<void> {
  await db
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
    });
}
