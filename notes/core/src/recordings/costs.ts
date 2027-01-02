import { RECORDING_SECONDS_MAX } from '@brainoid/notes-contract';
import { DOLLAR } from '../ai/runs.ts';

/** 録音から議事録を作るのに、先に取っておく費用。使った分が決まったら、そこまで減らす。 */

/** 会議の長さによらずにかかる、議事録を書く分。 */
const WRITING = 0.08 * DOLLAR;
/** 1時間ごとに増える分。文字起こしの料金（1分あたり約0.005ドル）と、それを読んで書く分。 */
const LISTENING_PER_HOUR = 0.32 * DOLLAR;
const READING_PER_HOUR = 0.1 * DOLLAR;

export const minutesCost = (seconds: number, hasTranscript: boolean): number =>
  Math.ceil(
    WRITING + (seconds / 3600) * (READING_PER_HOUR + (hasTranscript ? 0 : LISTENING_PER_HOUR)),
  );

/** この費用で、何秒の録音から作れるか。 */
export const affordableSeconds = (cost: number): number =>
  Math.min(
    RECORDING_SECONDS_MAX,
    Math.max(0, Math.floor(((cost - WRITING) / (READING_PER_HOUR + LISTENING_PER_HOUR)) * 3600)),
  );
