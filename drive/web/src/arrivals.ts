import type { FileHome, StartImage } from '@brainoid/drive/contract';
import { useSyncExternalStore } from 'react';
import { driveApi } from './api.ts';
import { holdWindow, inTurn, isFinal, sendPrepared } from './sending.ts';
import { prepareImage } from './shrink.ts';

/** ノートを通さずに入れる画像を、送るところ。一覧と、1つのファイルの画面を行き来しても、送り続ける。 */

/** 入れている途中か、入れられなかった画像。 */
export interface Arrival {
  id: string;
  file: File;
  home: FileHome;
  /** 手元で作った見本。まだ作っていなければnull。 */
  url: string | null;
  progress: number;
  isDone: boolean;
  /** 入れられなかった理由。 */
  error: unknown;
}

let arrivals: readonly Arrival[] = [];
/** 選ばれて、入れるプロジェクトが決まるのを待っている画像。 */
let chosen: readonly File[] = [];
let sending = 0;
let refresh = async () => {};
const listeners = new Set<() => void>();

function watch(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const useArrivals = () => useSyncExternalStore(watch, () => arrivals);
export const useChosen = () => useSyncExternalStore(watch, () => chosen);

function setArrivals(next: readonly Arrival[]): void {
  arrivals = next;
  for (const notify of listeners) notify();
}

/** 画像を選んだ。どのプロジェクトに入れるかが決まるまで、送らない。 */
export function choose(files: readonly File[]): void {
  chosen = files;
  for (const notify of listeners) notify();
}

/** 送り終えたあとに、一覧を読み直す方法を決めておく。 */
export function refreshWith(read: () => Promise<void>): void {
  refresh = read;
}

const change = (id: string, part: Partial<Arrival>) =>
  setArrivals(arrivals.map((one) => (one.id === id ? { ...one, ...part } : one)));

function drop(isOver: (arrival: Arrival) => boolean): void {
  for (const one of arrivals) if (isOver(one) && one.url) URL.revokeObjectURL(one.url);
  setArrivals(arrivals.filter((one) => !isOver(one)));
}

/** 選んだ画像を、このプロジェクトに入れる。 */
export function addTo(home: FileHome): void {
  const added = chosen.map((file) => ({
    id: crypto.randomUUID(),
    file,
    home,
    url: null,
    progress: 0,
    isDone: false,
    error: null,
  }));
  setArrivals([...arrivals, ...added]);
  choose([]);
  for (const arrival of added) void send(arrival);
}

/** 入れられなかったもののうち、送り直せば入るかもしれないものを、もう一度送る。 */
export function retry(): void {
  for (const one of arrivals) if (one.error && !isFinal(one.error)) void send(one);
}

/** 入れられなかったものを、あきらめる。 */
export const giveUp = () => drop(({ error }) => error !== null);

async function send({ id, file, home, url }: Arrival): Promise<void> {
  sending++;
  holdWindow(id, true);
  change(id, { error: null, progress: 0 });
  try {
    await inTurn(async () => {
      const prepared = await prepareImage(file);
      const { thumb, small } = prepared;
      if (!url) change(id, { url: URL.createObjectURL(thumb ?? small?.blob ?? file) });
      const desk = {
        start: (input: StartImage) => driveApi.startImage({ ...input, project: home.slug }),
        finish: driveApi.finishImage,
      };
      await sendPrepared(desk, id, prepared, (progress) => change(id, { progress }));
    });
    change(id, { isDone: true });
  } catch (error) {
    change(id, { error });
  } finally {
    holdWindow(id, false);
    sending--;
  }
  if (sending) return;
  // 全部終わってから、一覧に並べ直す。1つごとに読み直すと、何十回も読むことになる。
  await refresh();
  if (!sending) drop(({ isDone }) => isDone);
}
