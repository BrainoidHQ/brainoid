import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * 本文を読み書きする間は、同じサーバーを使う全員が待たされる。かかった時間を、頼んだ人の分として数える。
 * 大きさからの見積もりでは、細かい行や記号の多い本文で、何倍もずれる。
 */

type Spend = (ms: number) => void;
const payer = new AsyncLocalStorage<Spend>();

/** この中で本文を読み書きした時間を、この人の分にする。 */
export const workingFor = <T>(spend: Spend, run: () => T): T => payer.run(spend, run);

/** ここで測れない仕事を、時間に直して数える。 */
export const addWork = (ms: number): void => payer.getStore()?.(ms);

/** 本文を読み書きするところを包む。途中で待つ仕事は包まない。待った時間まで数えてしまう。 */
export function timed<T>(work: () => T): T {
  const startedAt = performance.now();
  try {
    return work();
  } finally {
    addWork(performance.now() - startedAt);
  }
}

/** あとで呼ばれても、いまの人の分として数えるようにする。 */
export const asNow = () => AsyncLocalStorage.snapshot();
