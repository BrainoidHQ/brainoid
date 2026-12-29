import type { Database } from '../db/client.ts';
import { log } from '../log.ts';
import { findUnindexed, indexPage } from './indexing.ts';

const BATCH = 50;
const WAIT_MIN_MS = 60_000;
const WAIT_MAX_MS = 24 * 60 * 60 * 1000;

/**
 * 反映が遅れているページを、見回りのたびに取り戻す。
 * 失敗し続けるページは、間を倍ずつ空けて試す。毎回試すと、ほかのページの番が回ってこない。
 */
export class CatchingUp {
  private readonly db: Database;
  private readonly batch: number;
  private readonly stuck = new Map<string, { wait: number; retryAt: number }>();

  constructor(db: Database, batch = BATCH) {
    this.db = db;
    this.batch = batch;
  }

  async run(olderThan: Date): Promise<void> {
    // 失敗し続けているページの分だけ多く調べて、ほかのページが後ろに隠れないようにする。
    const late = await findUnindexed(this.db, olderThan, this.batch + this.stuck.size);
    const now = Date.now();
    for (const [pageId, { retryAt }] of this.stuck) {
      if (retryAt <= now && !late.includes(pageId)) this.stuck.delete(pageId);
    }
    for (const pageId of late) {
      const before = this.stuck.get(pageId);
      if (before && before.retryAt > now) continue;
      try {
        await indexPage(this.db, pageId);
        this.stuck.delete(pageId);
      } catch (err) {
        const wait = before ? Math.min(before.wait * 2, WAIT_MAX_MS) : WAIT_MIN_MS;
        this.stuck.set(pageId, { wait, retryAt: Date.now() + wait });
        log.error({ err, pageId }, '反映の遅れを取り戻せませんでした');
      }
    }
  }
}
