import type { Upload } from '@brainoid/drive/contract';
import { ApiError, offline } from '@brainoid/shared-web/api.ts';

/** 録音や画像のファイルを、置き場に直接送るところ。 */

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
        (isRefused && expired) || 'ファイルを送れませんでした。もう一度試してください';
      reject(new ApiError('internal', message));
    };
    request.send(file);
  });
}
