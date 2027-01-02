import type { StartedImage, StartImage, Upload } from '@brainoid/drive-contract';
import { ApiError, offline, patiently } from '@brainoid/shared-web/api.ts';
import { type Prepared, UnusableImage } from './shrink.ts';

/** 録音や画像のファイルを、置き場に直接送るところ。Notesの画面も使う。 */

const busy = new Set<string>();

/** 送っている間に画面を閉じようとしたら、確かめてもらう。 */
export function holdWindow(id: string, isBusy: boolean): void {
  if (isBusy) busy.add(id);
  else busy.delete(id);
  window.onbeforeunload = busy.size ? (event) => event.preventDefault() : null;
}

interface PutOptions {
  /** 途中で、送るのをやめさせる。 */
  signal?: AbortSignal;
  /** 送り先が1時間で使えなくなったときに伝えること。 */
  expired?: string;
}

/** fetchでは、どこまで送ったかがわからない。onProgressには、送り終えたバイト数が届く。 */
export function put(
  { url, headers }: Upload,
  file: Blob,
  onProgress: (loaded: number) => void,
  { signal, expired }: PutOptions = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('PUT', url);
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
    request.upload.onprogress = ({ loaded }) => onProgress(Math.min(loaded, file.size));
    request.onerror = () => reject(offline());
    request.onabort = () => reject(signal?.reason);
    signal?.addEventListener('abort', () => request.abort());
    request.onload = () => {
      const { status } = request;
      // 412は、もう届いている。届いた知らせだけが、途中で切れていた。
      if (status < 300 || status === 412) {
        resolve();
        return;
      }
      const isRefused = status < 500 && status !== 408 && status !== 429;
      const message =
        (isRefused && expired) || 'ファイルを送信できませんでした。もう一度試してください';
      reject(new ApiError('internal', message));
    };
    request.send(file);
  });
}

/** 画像を入れ始め、入れ終わりを伝える相手。ノートに入れるときと、Driveに直接入れるときとで違う。 */
export interface Desk {
  start(input: StartImage): Promise<StartedImage>;
  finish(id: string): Promise<void>;
}

/** 整えた画像を送る。返事が届かずに失敗しても、同じ番号で、初めからやり直せる。 */
export async function sendPrepared(
  desk: Desk,
  id: string,
  { file, type, small, thumb }: Prepared,
  onProgress: (progress: number) => void,
): Promise<void> {
  const started = await patiently(() =>
    desk.start({
      id,
      name: file.name.slice(0, 255).trim() || '画像',
      type,
      size: file.size,
      small: small && { type: small.type, size: small.blob.size },
      thumbSize: thumb?.size ?? null,
    }),
  );
  const parts = [
    { to: started.upload, blob: file },
    { to: started.small, blob: small?.blob },
    { to: started.thumb, blob: thumb },
  ];
  const sent = parts.map(() => 0);
  const total = parts.reduce((sum, { blob }) => sum + (blob?.size ?? 0), 0);
  await Promise.all(
    parts.map(({ to, blob }, index) => {
      if (!to || !blob) return null;
      return put(to, blob, (loaded) => {
        sent[index] = loaded;
        onProgress(sent.reduce((sum, bytes) => sum + bytes, 0) / total);
      });
    }),
  );
  await patiently(() => desk.finish(id));
}

/** 送り直しても変わらない断られ方か。 */
export const isFinal = (error: unknown) =>
  error instanceof UnusableImage ||
  (error instanceof ApiError &&
    ['bad_request', 'forbidden', 'not_found', 'storage_full'].includes(error.code));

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
