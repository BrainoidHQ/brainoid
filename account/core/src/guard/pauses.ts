import { PAUSABLE, type Pausable, type Pause } from '@brainoid/account-contract';
import type { Queryable } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import { inArray } from 'drizzle-orm';
import { pauses } from '../people/schema.ts';

/**
 * 運営する人が止めているもの。止めるのは、管理画面の「緊急」から（emergency.ts）。
 *
 * pausesに行があれば、止まっている。止めても、何も消さない。'service' を止めると、ほかも全部止まる。
 */

/** 止まっていると言われた人が、自分のせいではなく、待てばよいとわかるようにする。 */
const MESSAGES: Record<Pausable, string> = {
  ai: '現在、AIの利用を停止しています。ノートはこのまま書き続けられます',
  outside:
    '現在、外部のAIからはノートを読めないようにしています。しばらくしてから、もう一度試してください',
  signup: '現在、新規登録を受け付けていません。しばらくしてから、もう一度試してください',
  payments: '現在、カードでの支払いを受け付けていません。しばらくしてから、もう一度試してください',
  files: '現在、画像や録音を追加できません。しばらくしてから、もう一度試してください',
  public: '現在、公開ノートの表示を停止しています。しばらくしてから、もう一度開いてください',
  service:
    '現在、サービスを停止しています。書いたノートは消えていません。しばらくしてから、もう一度開いてください',
};
export const pausedError = (what: Pausable) => new AppError('paused', MESSAGES[what]);

/** その場で確かめる。書き換えと同じトランザクションの中で使う。 */
export async function isPaused(db: Queryable, what: Pausable): Promise<boolean> {
  const found = await db
    .select({ what: pauses.what })
    .from(pauses)
    .where(inArray(pauses.what, [what, 'service']))
    .limit(1);
  return found.length > 0;
}

const FRESH_MS = 3_000;

/** 呼ばれるたびに確かめるもの。大量に呼ばれてもデータベースに響かないように、数秒は、前の答えを使う。 */
export class PauseBoard {
  private readonly db: Queryable;
  private readonly freshMs: number;
  private read: { at: number; paused: Promise<Set<Pausable>> } | undefined;

  constructor(db: Queryable, freshMs = FRESH_MS) {
    this.db = db;
    this.freshMs = freshMs;
  }

  async require(what: Pausable): Promise<void> {
    const paused = await this.current();
    if (paused.has('service')) throw pausedError('service');
    if (paused.has(what)) throw pausedError(what);
  }

  private current(): Promise<Set<Pausable>> {
    if (this.read && Date.now() - this.read.at < this.freshMs) return this.read.paused;
    const paused = listPauses(this.db).then((list) => new Set(list.map(({ what }) => what)));
    const read = { at: Date.now(), paused };
    this.read = read;
    // 失敗した答えは、覚えない。次に呼ばれたときに、読み直す。
    paused.catch(() => {
      if (this.read === read) this.read = undefined;
    });
    return paused;
  }
}

/** いま止めているもの。並ぶ順は、いつも同じ。 */
export async function listPauses(db: Queryable): Promise<Pause[]> {
  const rows = await db.select().from(pauses);
  return PAUSABLE.flatMap((what) => {
    const row = rows.find((each) => each.what === what);
    return row ? [{ what, pausedAt: row.createdAt.toISOString() }] : [];
  });
}
