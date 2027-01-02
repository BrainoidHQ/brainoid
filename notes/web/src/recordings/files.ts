import { holdWindow, put } from '@brainoid/drive-web/sending.ts';
import { dayOf, dayTitle, type Recording } from '@brainoid/notes-contract';
import { useSyncExternalStore } from 'react';
import { api } from '../api.ts';

/** 録音のファイルを読み、送るところ。 */

export const recordingsKey = (slug: string, noteId: string | null) => [
  'projects',
  slug,
  'recordings',
  noteId,
];

/** ブラウザーが種類を教えてくれないことがあるので、名前からも決める。 */
const TYPES: Record<string, string> = {
  '3gp': 'audio/3gpp',
  aac: 'audio/aac',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  amr: 'audio/amr',
  caf: 'audio/x-caf',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  mkv: 'video/x-matroska',
  mov: 'video/quicktime',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  oga: 'audio/ogg',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  weba: 'audio/webm',
  webm: 'audio/webm',
  wma: 'audio/x-ms-wma',
};
export const ACCEPTED = [
  'audio/*',
  'video/*',
  ...Object.keys(TYPES).map((name) => `.${name}`),
].join();

export function typeOf({ name, type }: File): string | null {
  // 「audio/mp4; codecs=…」の後ろは、要らない。
  const plain = type.split(';', 1)[0]?.trim() ?? '';
  if (/^(?:audio|video)\//.test(plain)) return plain;
  return TYPES[name.split('.').at(-1)?.toLowerCase() ?? ''] ?? null;
}

/** 録音の長さ。このブラウザーで読めない形ならnull。 */
export async function readSeconds(file: File): Promise<number | null> {
  const url = URL.createObjectURL(file);
  const audio = new Audio();
  try {
    return await new Promise((resolve) => {
      const settle = () => {
        if (Number.isFinite(audio.duration)) resolve(audio.duration || null);
        // ブラウザーで録ったファイルには、長さが書かれていない。終わりまで進めると、わかる。
        else audio.currentTime = Number.MAX_SAFE_INTEGER;
      };
      audio.addEventListener('loadedmetadata', settle);
      audio.addEventListener('durationchange', settle);
      audio.addEventListener('error', () => resolve(null));
      setTimeout(() => resolve(null), 10_000);
      audio.preload = 'metadata';
      audio.src = url;
    });
  } finally {
    audio.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

/** 名前を付けていない会議のノート。例：2027年1月5日 14:00の会議 */
export const meetingTitle = (startedAt: Date): string =>
  `${dayTitle(dayOf(startedAt))} ${startedAt.getHours()}:${String(startedAt.getMinutes()).padStart(2, '0')}の会議`;

// ---- 送る ----

export interface Sending {
  /** 0から1。 */
  progress: number;
  error: unknown;
  retry(): void;
  stop(): void;
}

/** この画面が送っている録音。ほかのノートに移っても、送り続ける。 */
const sendings = new Map<string, Sending>();
const listeners = new Set<() => void>();

function update(id: string, sending: Sending | null): void {
  if (sending) sendings.set(id, sending);
  else sendings.delete(id);
  for (const listener of listeners) listener();
  holdWindow(id, sending !== null && !sending.error);
}

/** 録音を消すときは、送るのもやめる。 */
export function stopSending(id: string): void {
  sendings.get(id)?.stop();
  update(id, null);
}

export const useSending = (id: string): Sending | undefined =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => sendings.get(id),
  );

interface Place {
  slug: string;
  noteId: string;
}

/** 録音を送り、送り終えたら、議事録を頼む。待たずに戻る。 */
export async function sendRecording(
  { slug, noteId }: Place,
  file: File,
  input: { type: string; seconds: number; startedAt: Date },
  onChanged: () => void,
): Promise<Recording> {
  const { recording, upload } = await api.startRecording(slug, noteId, {
    name: file.name.slice(0, 255),
    type: input.type,
    size: file.size,
    seconds: input.seconds,
    startedAt: input.startedAt.toISOString(),
  });
  const { id } = recording;
  const stopping = new AbortController();
  const { signal } = stopping;
  let isSent = false;
  const attempt = async () => {
    const show = (progress: number, error: unknown = null) => {
      if (signal.aborted) return;
      const retry = () => void attempt();
      update(id, { progress, error, retry, stop: () => stopping.abort() });
    };
    show(isSent ? 1 : 0);
    try {
      if (!isSent) {
        await put(upload, file, (loaded) => show(loaded / file.size), {
          signal,
          expired: '時間が経過したため、送信できません。録音を選択し直してください',
        });
      }
      isSent = true;
      if (signal.aborted) return;
      await api.requestMinutes(slug, noteId, id);
      update(id, null);
    } catch (error) {
      show(0, error);
    }
    onChanged();
  };
  void attempt();
  return recording;
}
