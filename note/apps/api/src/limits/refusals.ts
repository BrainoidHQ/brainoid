import { log } from '../log.ts';
import { Meter } from './meter.ts';

/**
 * 断った相手の記録。運営する人が、だれが多く使っているかを調べられるようにする。
 * 断るたびに残すと、それだけで費用がかかるので、1人につき1分に1つまでにする。
 */
export class Refusals {
  private readonly notes = new Meter({ burst: 1, perSecond: 1 / 60 });
  private readonly all = new Meter({ burst: 1_000, perSecond: 1 });
  private readonly alarms = new Meter({ burst: 1, perSecond: 1 / 3600 });

  /** ログインしていない相手なら、whoはnull。どこから来たかは残さない。 */
  add(who: Record<string, string> | null): void {
    if (who && this.notes.take(JSON.stringify(who)) === 0) {
      log.warn(who, '使いすぎている人を断りました');
    }
    // ERRORで残すと、運営する人にメールが届く。
    if (this.all.take('') > 0 && this.alarms.take('') === 0) {
      log.error('断る数が、急に増えています。大量のアクセスを受けているかもしれません');
    }
  }
}
