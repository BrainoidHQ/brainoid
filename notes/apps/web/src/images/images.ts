import { type ImageView, VIEWED_FILES_MAX } from '@brainoid/contract';
import { ApiError, patiently } from '@brainoid/shared-web/api.ts';
import { useCallback, useSyncExternalStore } from 'react';
import { api } from '../api.ts';
import { holdWindow, put } from '../sending.ts';
import { type Prepared, prepareImage, UnusableImage } from './shrink.ts';

/**
 * ノートに入れた画像を、送り、見せるところ。本文の編集画面と、ほかの画面で共有する。
 *
 * 画像を見るURLは、10分で切れる。本文には番号だけを書き、見せるときに、まとめてURLを受け取る。
 */

export type Shown =
  /** urlは、送る前に縮めた画像。まだ縮めていなければnull。 */
  | { state: 'sending'; url: string | null; progress: number; isFailed: boolean }
  | { state: 'ready'; url: string }
  /** uploadingは、入れた人の画面が、まだ送っている。lateは、待っても届かなかった。 */
  | { state: 'asking' | 'uploading' | 'late' | 'trashed' | 'missing' | 'broken' };

const ASKING: Shown = { state: 'asking' };
/** 切れる少し前に、受け取り直す。 */
const LINK_MS = 9 * 60_000;
/** 受け取ったばかりのURLで読めなければ、URLが切れたせいではない。 */
const FRESH_MS = 30_000;
const ASK_DELAY_MS = 30;
/** 送っている途中の画像は、3秒、6秒、12秒と、間を空けながら、10分ほど待つ。 */
const WAIT_MS = 3_000;
const WAITS = 8;

interface Image {
  slug: string;
  id: string;
  shown: Shown;
  askedAt: number;
  waits: number;
  timer: ReturnType<typeof setTimeout> | undefined;
  listeners: Set<() => void>;
}
const images = new Map<string, Image>();

function imageAt(slug: string, id: string): Image {
  const key = `${slug}/${id}`;
  const found = images.get(key);
  if (found) return found;
  const image: Image = {
    slug,
    id,
    shown: ASKING,
    askedAt: 0,
    waits: 0,
    timer: undefined,
    listeners: new Set(),
  };
  images.set(key, image);
  return image;
}

function show(image: Image, shown: Shown): void {
  image.shown = shown;
  for (const listener of image.listeners) listener();
}

// ---- 見る ----

export const readImage = (slug: string, id: string): Shown => imageAt(slug, id).shown;

/** 見せている間、呼んでおく。返した関数で、やめる。 */
export function watchImage(slug: string, id: string, listener: () => void): () => void {
  const image = imageAt(slug, id);
  const isFirst = !image.listeners.size;
  image.listeners.add(listener);
  if (isFirst && image.shown.state !== 'sending') {
    const isReady = image.shown.state === 'ready';
    const isOld = Date.now() - image.askedAt > LINK_MS;
    if (isReady && isOld) image.shown = ASKING;
    if (!isReady || isOld) {
      image.waits = 0;
      ask(image);
    }
  }
  return () => {
    image.listeners.delete(listener);
    if (!image.listeners.size) clearTimeout(image.timer);
  };
}

export function useImage(slug: string, id: string): Shown {
  const watch = useCallback((listener: () => void) => watchImage(slug, id, listener), [slug, id]);
  return useSyncExternalStore(watch, () => readImage(slug, id));
}

/** 受け取ったURLで、画像を読めなかった。切れていただけなら、受け取り直す。 */
export function reportBroken(slug: string, id: string, url: string): void {
  const image = imageAt(slug, id);
  if (image.shown.state !== 'ready' || image.shown.url !== url) return;
  if (Date.now() - image.askedAt < FRESH_MS || image.askedAt === Number.POSITIVE_INFINITY) {
    show(image, { state: 'broken' });
    return;
  }
  show(image, ASKING);
  ask(image);
}

const queue = new Set<Image>();

function ask(image: Image): void {
  if (!queue.size) setTimeout(flush, ASK_DELAY_MS);
  queue.add(image);
}

/** 1つのノートの画像は、まとめて1回で聞く。 */
function flush(): void {
  const wanted = [...queue].filter(({ shown }) => shown.state !== 'sending');
  const bySlug = Map.groupBy(wanted, ({ slug }) => slug);
  queue.clear();
  for (const [slug, asked] of bySlug) {
    for (let from = 0; from < asked.length; from += VIEWED_FILES_MAX) {
      void askTogether(slug, asked.slice(from, from + VIEWED_FILES_MAX));
    }
  }
}

async function askTogether(slug: string, asked: Image[]): Promise<void> {
  try {
    const ids = asked.map(({ id }) => id);
    const views = new Map((await api.viewImages(slug, ids)).map((view) => [view.id, view]));
    for (const image of asked) settle(image, views.get(image.id));
  } catch (error) {
    const isClosed = error instanceof ApiError && error.code === 'not_found';
    for (const image of asked) {
      if (image.shown.state === 'sending') continue;
      show(image, { state: isClosed ? 'missing' : 'broken' });
      // 通信が戻ったら、見えるようにする。
      if (!isClosed) askLater(image);
    }
  }
}

function settle(image: Image, view: ImageView | undefined): void {
  if (image.shown.state === 'sending') return;
  image.askedAt = Date.now();
  if (view?.state === 'uploading') {
    show(image, { state: askLater(image) ? 'uploading' : 'late' });
  } else if (view?.state === 'ready') show(image, { state: 'ready', url: view.url });
  else show(image, { state: view?.state ?? 'missing' });
}

function askLater(image: Image): boolean {
  if (image.waits >= WAITS) return false;
  clearTimeout(image.timer);
  if (image.listeners.size) {
    image.timer = setTimeout(() => ask(image), WAIT_MS * 2 ** image.waits);
    image.waits++;
  }
  return true;
}

/** ごみ箱に入れたり、戻したりしたあとで、どの画面でも確かめ直す。 */
export function forgetImages(): void {
  for (const image of images.values()) {
    if (image.shown.state === 'sending') continue;
    image.askedAt = 0;
    if (image.listeners.size) ask(image);
  }
}

// ---- 送る ----

/** 入れられなかったか、送れなかった画像。画面の下で知らせる。 */
export interface Problem {
  id: string;
  name: string;
  error: unknown;
  /** もう一度送る。送り直しても入らないものならnull。 */
  retry: (() => void) | null;
  /** 知らせを閉じる。送れなかった画像なら、あきらめて、入れた場所から外す。 */
  close(): void;
}
let problems: readonly Problem[] = [];
const problemListeners = new Set<() => void>();

function setProblem(id: string, problem: Problem | null): void {
  problems = [...problems.filter((one) => one.id !== id), ...(problem ? [problem] : [])];
  for (const listener of problemListeners) listener();
}
export const useProblems = (): readonly Problem[] =>
  useSyncExternalStore(
    (listener) => {
      problemListeners.add(listener);
      return () => problemListeners.delete(listener);
    },
    () => problems,
  );

/** 送る前からわかっている理由で、断る。 */
export function refuseImage(file: File, message: string): void {
  const id = crypto.randomUUID();
  const close = () => setProblem(id, null);
  setProblem(id, { id, name: file.name, error: new UnusableImage(message), retry: null, close });
}

/** 送り直しても変わらない断られ方か。 */
const isFinal = (error: unknown) =>
  error instanceof UnusableImage ||
  (error instanceof ApiError &&
    ['bad_request', 'forbidden', 'not_found', 'storage_full'].includes(error.code));

/**
 * 画像を送り始め、待たずに戻る。番号は呼ぶ側が決め、送り終える前から本文に書いておく。
 * 入れられない画像だったら、onRefusedで、書いた場所から外してもらう。
 * ほかのノートに移っても、送り続ける。
 */
export function sendImage(slug: string, id: string, file: File, onRefused: () => void): void {
  const image = imageAt(slug, id);
  let prepared: Prepared | null = null;
  let url: string | null = null;
  const report = (progress: number, isFailed = false) =>
    show(image, { state: 'sending', url, progress, isFailed });
  const giveUp = () => {
    if (url) URL.revokeObjectURL(url);
    image.askedAt = Date.now();
    show(image, { state: 'missing' });
    onRefused();
  };

  const attempt = async () => {
    setProblem(id, null);
    holdWindow(id, true);
    report(0);
    try {
      url = await inTurn(async () => {
        prepared ??= await prepareImage(file);
        url ??= URL.createObjectURL(prepared.small?.blob ?? file);
        report(0);
        await upload(slug, id, prepared, report);
        return url;
      });
      // 送った画面では、手元の縮小版を見せ続ける。URLは切れない。
      image.askedAt = Number.POSITIVE_INFINITY;
      show(image, { state: 'ready', url });
    } catch (error) {
      const isOver = isFinal(error);
      if (isOver) giveUp();
      else report(0, true);
      setProblem(id, {
        id,
        name: file.name,
        error,
        retry: isOver ? null : () => void attempt(),
        close: () => {
          setProblem(id, null);
          if (!isOver) giveUp();
        },
      });
    } finally {
      holdWindow(id, false);
    }
  };
  void attempt();
}

/** 整えた画像を送る。返事が届かずに失敗しても、同じ番号で、初めからやり直せる。 */
export async function upload(
  slug: string,
  id: string,
  { file, type, small }: Prepared,
  onProgress: (progress: number) => void,
): Promise<void> {
  const started = await patiently(() =>
    api.startImage(slug, {
      id,
      name: file.name.slice(0, 255).trim() || '画像',
      type,
      size: file.size,
      small: small && { type: small.type, size: small.blob.size },
    }),
  );
  const total = file.size + (small?.blob.size ?? 0);
  const sent = [0, 0];
  const count = (index: number) => (loaded: number) => {
    sent[index] = loaded;
    onProgress(((sent[0] ?? 0) + (sent[1] ?? 0)) / total);
  };
  await Promise.all([
    put(started.upload, file, count(0)),
    started.small && small && put(started.small, small.blob, count(1)),
  ]);
  await patiently(() => api.finishImage(slug, id));
}

/** 大きな写真を何枚も同時に開くと、スマホではメモリが足りなくなる。 */
const TOGETHER = 2;
let working = 0;
const waiting: (() => void)[] = [];

export async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (working >= TOGETHER) await new Promise<void>((resolve) => waiting.push(resolve));
  else working++;
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else working--;
  }
}

// ---- 選ぶ ----

/** 端末の写真や画像を選んでもらう。やめたら、返らない。 */
export function chooseImages(onChosen: (files: File[]) => void): void {
  const input = document.createElement('input');
  input.type = 'file';
  // 「.heic」を足すと、iPhoneが、ほかの人の画面で開けない形のまま渡してくる。
  input.accept = 'image/*';
  input.multiple = true;
  input.hidden = true;
  input.onchange = () => {
    input.remove();
    onChosen([...(input.files ?? [])]);
  };
  input.oncancel = () => input.remove();
  // 画面に置いておかないと、選んでいる間に捨てられることがある。
  document.body.append(input);
  input.click();
}
