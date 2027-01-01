import type { Upload } from '@brainoid/drive/contract';
import { z } from 'zod';
import { FILE_BYTES_MAX } from './recordings.ts';

/** ノートに入れる画像と、入れたファイルの容量のための、画面とサーバーの約束。 */

/** 入れられる画像。SVGはプログラムを入れられるので、預からない。 */
export const IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/heic',
  'image/heif',
] as const;
/** 縮小版の形。撮影した場所などの情報は、画面が縮小版を作るときに消える。 */
export const SMALL_TYPES = ['image/webp', 'image/jpeg', 'image/png'] as const;
/** 縮小版の、長いほうの辺（ピクセル）。本文の幅いっぱいに、細かい画面で見せても足りる。 */
export const SMALL_SIDE = 1600;
export const SMALL_BYTES_MAX = 5 * 1024 * 1024;
/** 一度に調べられる画像の数。 */
export const VIEWED_FILES_MAX = 100;

const sizeSchema = z.int().positive('中身のないファイルです');

export const startImageSchema = z
  .strictObject({
    /** 本文に先に書けるように、番号は画面が決める。 */
    id: z.uuid().toLowerCase(),
    name: z.string().trim().min(1).max(255),
    type: z.enum(IMAGE_TYPES, 'JPEG、PNG、GIF、WebP、AVIF、HEICの画像を選んでください'),
    size: sizeSchema.max(FILE_BYTES_MAX, '画像が大きすぎます。1つ200MBまでです'),
    /** 動くGIFだけは、縮小版を作らず、そのまま見せる。 */
    small: z
      .strictObject({ type: z.enum(SMALL_TYPES), size: sizeSchema.max(SMALL_BYTES_MAX) })
      .nullable(),
  })
  .refine(
    ({ type, size, small }) => small || (type === 'image/gif' && size <= SMALL_BYTES_MAX),
    '縮小版がありません',
  );
export type StartImage = z.infer<typeof startImageSchema>;

/** 元の画像と、縮小版の送り先。 */
export interface StartedImage {
  upload: Upload;
  small: Upload | null;
}

export const viewImagesSchema = z.strictObject({
  ids: z.array(z.uuid()).min(1).max(VIEWED_FILES_MAX),
});
/** 本文に出す画像。urlは縮小版のもので、10分の間だけ開ける。 */
export type ImageView =
  | { id: string; state: 'ready'; url: string }
  /** uploadingは、入れた人の画面が、まだ送っている。missingは、ないか、ほかのプロジェクトのもの。 */
  | { id: string; state: 'uploading' | 'trashed' | 'missing' };

export interface StoredFile {
  id: string;
  kind: 'image' | 'recording';
  name: string;
  /** 縮小版も合わせた大きさ。 */
  size: number;
  createdAt: string;
  /** 削除したプロジェクトのものならnull。 */
  project: { slug: string; name: string } | null;
  /** 使っているノートのタイトル。 */
  notes: string[];
  /** ごみ箱に入っていれば、完全に消える日時。 */
  purgeAt: string | null;
  /** ごみ箱に入れたり、元に戻したりできるか。録音は、ごみ箱に入れず、ノートで消す。 */
  mayTrash: boolean;
  /** 縮小版のURL。録音ならnull。 */
  smallUrl: string | null;
}

/** 1つのファイルの画面。urlは元のファイルを開くもので、downloadUrlは保存するもの。 */
export interface StoredFileDetail extends StoredFile {
  type: string;
  url: string;
  downloadUrl: string;
}

export interface StoredFileList {
  files: StoredFile[];
  /** 続きがあれば、次に渡す値。 */
  next: string | null;
}

/** 1人の容量の枠。ほかの人のプロジェクトに入れた分も、自分の枠から引く。 */
export interface StorageUse {
  /** 使っている大きさ。ごみ箱の分も含む。 */
  used: number;
  trashed: number;
  limit: number;
}
