/** 録音と、議事録。 */

export { answerQuestion, nameSpeaker } from './answers.ts';
export { createListener, type Listener, type Transcriber } from './listening.ts';
export { type Ears, makeMinutes } from './minutes.ts';
export {
  eraseRecording,
  getAudio,
  getTranscript,
  listRecordings,
  type RecordingDependencies,
  recordingAllowance,
  requestMinutes,
  startRecording,
  stopMinutes,
} from './recordings.ts';
export type { Word } from './voices.ts';
