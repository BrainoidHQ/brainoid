import type { Database } from '@brainoid/shared-server';
import { log } from '@brainoid/shared-server';
import { findUnindexed, indexNote } from './indexing.ts';

const BATCH = 50;
const WAIT_MIN_MS = 60_000;
const WAIT_MAX_MS = 24 * 60 * 60 * 1000;

/**
 * 反映が遅れているノートを、見回りのたびに取り戻す。
 * 失敗し続けるノートは、間を倍ずつ空けて試す。毎回試すと、ほかのノートの番が回ってこない。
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
    // 失敗し続けているノートの分だけ多く調べて、ほかのノートが後ろに隠れないようにする。
    const late = await findUnindexed(this.db, olderThan, this.batch + this.stuck.size);
    const now = Date.now();
    for (const [noteId, { retryAt }] of this.stuck) {
      if (retryAt <= now && !late.includes(noteId)) this.stuck.delete(noteId);
    }
    for (const noteId of late) {
      const before = this.stuck.get(noteId);
      if (before && before.retryAt > now) continue;
      try {
        await indexNote(this.db, noteId);
        this.stuck.delete(noteId);
      } catch (err) {
        const wait = before ? Math.min(before.wait * 2, WAIT_MAX_MS) : WAIT_MIN_MS;
        this.stuck.set(noteId, { wait, retryAt: Date.now() + wait });
        log.error({ err, noteId }, '未反映の更新を反映できませんでした');
      }
    }
  }
}
