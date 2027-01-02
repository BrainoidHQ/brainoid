import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { FileSource } from '@brainoid/drive-core';
import { type AudioProblem, RECORDING_SECONDS_MAX } from '@brainoid/notes-contract';
import { log } from '@brainoid/shared-server';
import { ModelError } from '../ai/model.ts';
import { joinParts, type Part, type Word } from './voices.ts';

/** 録音を文字にする。音声の形と長さをそろえて分け、文字にする相手に渡し、つなぎ直すところまでを受け持つ。 */

/** 文字にする相手との約束。ほかの会社のものに替えるときは、これを満たすものを1つ作る。 */
export interface Transcriber {
  /** 時刻は、渡した音声の始まりから数える。costは、100万分の1ドル。 */
  transcribe(
    audio: Uint8Array,
    options: { seconds: number; signal: AbortSignal },
  ): Promise<{ words: Word[]; cost: number }>;
}

export interface Listener {
  listen(source: FileSource, options: ListenOptions): Promise<{ seconds: number; words: Word[] }>;
}

export interface ListenOptions {
  /** 費用の枠を取ってある長さ。 */
  seconds: number;
  signal: AbortSignal;
  /** 費用がかかるたびに呼ぶ。途中で止まっても、使った分を数えられるようにする。 */
  onSpent(cost: number): void;
}

/** 録音のほうに理由があって、文字にできない。 */
export class AudioError extends Error {
  readonly problem: AudioProblem;
  /** 測った長さ。 */
  readonly seconds: number | null;

  constructor(problem: AudioProblem, seconds: number | null = null, cause?: unknown) {
    super('録音の文字起こしができません', { cause });
    this.name = 'AudioError';
    this.problem = problem;
    this.seconds = seconds;
  }
}

/** 話者を分けて文字にできるのは、1回に30分まで。 */
const PART_SECONDS = 29 * 60;
/** 話者を合わせるために、前の一部と重ねる長さ。短いと、その間に1人しか話さないことが多い。 */
const OVERLAP_SECONDS = 90;
const AT_ONCE = 4;
/** 画面が読み取った長さとの、許す違い。ファイルの形によって、少しずれる。 */
const isTooLong = (seconds: number, reserved: number) => seconds > reserved * 1.02 + 10;

/** 同じ長さに分ける。最後の一部だけが短いと、話者を合わせにくい。 */
export function splitSeconds(
  total: number,
  longest = PART_SECONDS,
): { from: number; to: number }[] {
  if (total <= longest) return [{ from: 0, to: total }];
  const count = Math.ceil((total - OVERLAP_SECONDS) / (longest - OVERLAP_SECONDS));
  const step = (total - OVERLAP_SECONDS) / count;
  return Array.from({ length: count }, (_, index) => ({
    from: index * step,
    to: Math.min(total, (index + 1) * step + OVERLAP_SECONDS),
  }));
}

export function createListener(transcriber: Transcriber, partSeconds = PART_SECONDS): Listener {
  return {
    async listen(source, { seconds: reserved, signal, onSpent }) {
      const folder = await mkdtemp(join(tmpdir(), 'recording-'));
      try {
        const whole = join(folder, 'whole.ogg');
        const seconds = await convert(source, whole, signal);
        if (isTooLong(seconds, reserved)) throw new AudioError('longer', seconds);
        const waiting = splitSeconds(seconds, partSeconds).entries();
        const parts: Part[] = [];
        const worker = async () => {
          for (const [index, { from, to }] of waiting) {
            const path = join(folder, `${index}.ogg`);
            await cut(whole, path, from, to, signal);
            const audio = await readFile(path);
            const heard = await transcriber.transcribe(audio, { seconds: to - from, signal });
            onSpent(heard.cost);
            const words = heard.words.map((word) => ({
              ...word,
              from: word.from + from,
              to: word.to + from,
            }));
            parts[index] = { from, to, words };
          }
        };
        await Promise.all(Array.from({ length: AT_ONCE }, worker));
        const words = joinParts(parts);
        if (!words.length) throw new AudioError('silent', seconds);
        return { seconds, words };
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
  };
}

// ---- ffmpeg ----

const run = promisify(execFile);
/**
 * 読むのは、だれが作ったかわからないファイル。ほかのファイルやURLを読みに行かせる形（再生リストなど）は、受け付けない。
 * ここにある形は、どれも、そのファイルの中だけで完結する。
 */
const FORMATS = 'aac,aiff,amr,asf,caf,flac,matroska,mov,mp3,ogg,wav,w64';

/** 環境変数には、ほかのサービスの鍵がある。渡さない。 */
const ffmpeg = (command: 'ffmpeg' | 'ffprobe', args: string[], signal: AbortSignal) =>
  run(command, args, {
    signal,
    env: { PATH: process.env.PATH ?? '', HOME: tmpdir() },
    maxBuffer: 1024 * 1024,
  });

/** イメージに入れてある、証明書の一覧（Dockerfile）。 */
const CERTIFICATES = '/etc/ssl/certs/ca-certificates.crt';

/** 録音の読み方。 */
export function inputOf({ path, headers }: FileSource): string[] {
  const formats = ['-format_whitelist', FORMATS];
  if (!/^https?:/.test(path)) {
    return ['-protocol_whitelist', 'file', ...formats, '-i', `file:${path}`];
  }
  const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`);
  return [
    ...['-protocol_whitelist', 'https,tls,tcp', ...formats],
    // ffmpegは、言わないと相手の証明書を確かめずに、置き場を読む鍵を送ってしまう。
    ...['-tls_verify', '1', '-ca_file', CERTIFICATES],
    ...['-headers', lines.join(''), '-i', path],
  ];
}

/** 声を聞き取るのに足りる、小さな形にそろえる。長さを返す。 */
async function convert(source: FileSource, to: string, signal: AbortSignal): Promise<number> {
  try {
    await ffmpeg(
      'ffmpeg',
      [
        ...['-nostdin', '-v', 'error', '-y'],
        ...inputOf(source),
        ...['-map', '0:a:0', '-map_metadata', '-1'],
        // 受け付ける長さより少し先まで読めば、長すぎることがわかる。
        ...['-t', String(RECORDING_SECONDS_MAX + 60)],
        ...['-ac', '1', '-ar', '16000', '-c:a', 'libopus', '-b:a', '32k', '-application', 'voip'],
        to,
      ],
      signal,
    );
    const { stdout } = await ffmpeg(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', to],
      signal,
    );
    const seconds = Number.parseFloat(stdout);
    if (!(seconds > 0)) throw new Error('長さがありません');
    return seconds;
  } catch (error) {
    if (signal.aborted) throw error;
    if (isMissing(error)) throw new ModelError('unavailable', new Error('ffmpegがありません'));
    // 置き場につながらなかったのと、読めない形だったのとは、ここでは見分けない。ログには、理由を残す。
    log.warn({ err: withoutCommand(error) }, '録音を読めませんでした');
    throw new AudioError('unreadable');
  }
}

async function cut(path: string, to: string, from: number, until: number, signal: AbortSignal) {
  await ffmpeg(
    'ffmpeg',
    [
      ...['-nostdin', '-v', 'error', '-y'],
      ...['-ss', from.toFixed(3), '-t', (until - from).toFixed(3), '-i', path],
      ...['-c', 'copy', to],
    ],
    signal,
  );
}

const isMissing = (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

/** 失敗した命令の文字には、置き場を読む鍵が入っている。ログに残さない。 */
const withoutCommand = (error: unknown) => ({
  message:
    String((error as { stderr?: unknown }).stderr ?? '').slice(0, 500) || '理由はわかりません',
});
