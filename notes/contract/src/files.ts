/** ノートに入れる画像のための、画面とサーバーの約束。ファイルそのものの約束は、drive/core にある。 */

export {
  FILE_BYTES_MAX,
  type StartedImage,
  type StartImage,
  type StorageUse,
  startImageSchema,
} from '@brainoid/drive/contract';

/** 本文に出す画像。urlは縮小版のもので、10分の間だけ開ける。 */
export type ImageView =
  | { id: string; state: 'ready'; url: string }
  /** uploadingは、入れた人の画面が、まだ送っている。missingは、ないか、ほかのプロジェクトのもの。 */
  | { id: string; state: 'uploading' | 'trashed' | 'missing' };
