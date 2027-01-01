import { z } from 'zod';
import type { ReplyProblem } from './index.ts';

/** 録音から議事録を作るための、画面とサーバーの約束。 */

/** 1つのファイルの大きさ。Driveに入れるファイルと、同じ上限にする。 */
export const FILE_BYTES_MAX = 200 * 1024 * 1024;
/** 1つの録音の長さ。これより長いと、1回の仕事の時間に収まらない。 */
export const RECORDING_SECONDS_MAX = 4 * 60 * 60;
/** 議事録を書くノートの型。最初から用意してあるクラスの1つ。 */
export const MEETING_CLASS = '会議';
export const MEETING_DAY = '開催日';
export const MEETING_PEOPLE = '参加者';

export const startRecordingSchema = z.strictObject({
  name: z.string().trim().min(1).max(255),
  /** 会議アプリは、音声だけでも動画のファイルで残すことがある。 */
  type: z
    .string()
    .regex(/^(?:audio|video)\/[\w.+-]{1,60}$/, '音声か動画のファイルを選んでください'),
  size: z
    .int()
    .positive('中身のないファイルです')
    .max(FILE_BYTES_MAX, 'ファイルが大きすぎます。200MBまでです'),
  /** 画面が読んだ長さ。費用の枠を取るのに使い、文字にする前に、サーバーが測り直す。 */
  seconds: z.number().positive().max(RECORDING_SECONDS_MAX, '録音が長すぎます。4時間までです'),
  /** 会議が始まった日時。「来週の水曜」は、この日から数える。 */
  startedAt: z.iso.datetime({ offset: true }),
});
export type StartRecording = z.infer<typeof startRecordingSchema>;

/** ファイルの送り先。この期限だけ使え、この大きさのものしか受け取らない。 */
export interface Upload {
  url: string;
  headers: Record<string, string>;
}

export interface StartedRecording {
  recording: Recording;
  upload: Upload;
}

export const RECORDING_STEPS = [
  /** ファイルを送っている途中。送るのをやめたものも、ここに残る。 */
  'uploading',
  'waiting',
  'transcribing',
  'writing',
  'done',
  'stopped',
  'failed',
] as const;
export type RecordingStep = (typeof RECORDING_STEPS)[number];
/** サーバーが働いている間。ここから先は、画面を閉じてもよい。 */
export const isMakingMinutes = ({ step }: { step: RecordingStep }) =>
  step === 'waiting' || step === 'transcribing' || step === 'writing';

/** 録音に理由があって、議事録を作れなかった。 */
export const AUDIO_PROBLEMS = [
  /** 音声として読めない。 */
  'unreadable',
  /** 話している声が見つからない。 */
  'silent',
  /** 画面が伝えた長さより、ずっと長い。費用の枠が足りない。 */
  'longer',
] as const;
export type AudioProblem = (typeof AUDIO_PROBLEMS)[number];

/** AIにわからなかったこと。答えなくても、議事録とやることは使える。 */
export type MinutesQuestion =
  /** 日付のない「やること」は、いつまでか。textは、本文のその行の文字。 */
  | { id: string; kind: 'date'; text: string }
  /** 「話者1」は、だれか。quoteは、その人の発言の1つ。 */
  | { id: string; kind: 'speaker'; speaker: number; quote: string; guess: string | null }
  /** 仮の名前のままのノートを、この名前にするか。 */
  | { id: string; kind: 'title'; title: string };
/** 一度に聞く数。多いと、答える気がなくなる。 */
export const MINUTES_QUESTIONS_MAX = 3;

export interface Recording {
  id: string;
  name: string;
  seconds: number;
  startedAt: string;
  /** 録音を入れた人の名前。退会していればnull。 */
  by: string | null;
  step: RecordingStep;
  problem: ReplyProblem | AudioProblem | null;
  /** 録音だけを消したあとは、false。 */
  hasAudio: boolean;
  hasTranscript: boolean;
  /** 録音を消せるか。入れた人と、プロジェクトの所有者だけが消せる。 */
  mayErase: boolean;
  questions: MinutesQuestion[];
}

/** 続けて話した、ひとまとまり。 */
export interface Utterance {
  /** 録音の始まりからの秒数。 */
  at: number;
  /** 1から始まる、話者の番号。 */
  speaker: number;
  text: string;
}
/** 文字起こしの全文。本文には入れないので、検索にも、一般公開のページにも出ない。 */
export interface Transcript {
  utterances: Utterance[];
  speakers: Speaker[];
}
export interface Speaker {
  /** 1つのノートの中で、重ならない番号。録音を2つ入れても、「話者1」は1人だけになる。 */
  speaker: number;
  /** わからなければnull。 */
  name: string | null;
}
export const speakerLabel = (speaker: number, name: string | null = null) =>
  name ?? `話者${speaker}`;

/** 人の名前。本文に [[名前]] と書けるものだけを受け取る。 */
export const personNameSchema = z
  .string()
  .trim()
  .min(1, '名前を入力してください')
  .max(60, '名前は60文字までです')
  .regex(/^[^[\]/\n][^[\]\n]*$/, '名前に [ と ] は使えません');

/**
 * 確かめるカードへの答え。nullは「決めない」「あとで」。
 * 日付なら '2027-01-06'、話者なら nameSpeakerSchema と同じもの、会議の名前ならその名前。
 */
export const answerQuestionSchema = z.strictObject({
  answer: z.string().trim().min(1).max(300).nullable(),
});
/** 話者の名前か、参加者なら '@ユーザー名'。 */
export const nameSpeakerSchema = z.strictObject({ name: personNameSchema });

/** いまのAIの残りで、あと何秒の録音から議事録を作れるか。 */
export interface RecordingAllowance {
  seconds: number;
}
