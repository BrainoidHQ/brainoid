import type { PlusOffer } from '@brainoid/shared-contract';
import type { PlusEnv } from '../env.ts';

/** 会費のBrainoid Plusで、何がどれだけ増えるか。量は、サーバーの設定で決める。 */

/** このサーバーに、Plusがあるか。 */
export const hasPlusPlan = (env: Pick<PlusEnv, 'STORAGE_GB_WITH_PLUS'>) =>
  env.STORAGE_GB_WITH_PLUS !== undefined;

/** 画面で、Plusの説明に使う。録音を預かれるかは、製品の側が知っている。 */
export const plusOffer = (env: PlusEnv, takesRecordings: boolean): PlusOffer | null =>
  env.STORAGE_GB_WITH_PLUS === undefined
    ? null
    : {
        yen: env.PLUS_YEN,
        gb: env.STORAGE_GB_WITH_PLUS,
        freeGb: env.STORAGE_GB_PER_PERSON,
        historyDays: env.HISTORY_DAYS_WITH_PLUS,
        freeHistoryDays: env.HISTORY_DAYS,
        recordings: takesRecordings
          ? { mb: env.RECORDING_MB_WITH_PLUS, freeMb: env.RECORDING_MB }
          : null,
      };
