import { z } from 'zod';

/** ファイルの預け方と、Driveの画面について、APIと画面が共有する約束。 */

/** ファイルの送り先。この期限だけ使え、この大きさのものしか受け取らない。 */
export interface Upload {
  url: string;
  headers: Record<string, string>;
}

/** 1つのファイルの大きさ。 */
export const FILE_BYTES_MAX = 200 * 1024 * 1024;

// ---- 画像を入れる ----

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

/** 一覧に並べる見本の、短いほうの辺。細かい画面のスマホで、3つ並べても足りる。 */
export const THUMB_SIDE = 400;
export const THUMB_BYTES_MAX = 512 * 1024;

const sizeSchema = z.int().positive('空のファイルです');

export const startImageSchema = z
  .strictObject({
    /** 本文に先に書けるように、番号は画面が決める。 */
    id: z.uuid().toLowerCase(),
    name: z.string().trim().min(1).max(255),
    type: z.enum(IMAGE_TYPES, 'JPEG、PNG、GIF、WebP、AVIF、HEICの画像を選んでください'),
    size: sizeSchema.max(FILE_BYTES_MAX, '画像が大きすぎます。1ファイル200MBまでです'),
    /** 動くGIFだけは、縮小版を作らず、そのまま見せる。 */
    small: z
      .strictObject({ type: z.enum(SMALL_TYPES), size: sizeSchema.max(SMALL_BYTES_MAX) })
      .nullable(),
    /** 一覧に並べる見本（JPEG）の大きさ。作らない画面もある。 */
    thumbSize: sizeSchema.max(THUMB_BYTES_MAX).nullable().default(null),
  })
  .refine(
    ({ type, size, small }) => small || (type === 'image/gif' && size <= SMALL_BYTES_MAX),
    '縮小版がありません',
  );
export type StartImage = z.input<typeof startImageSchema>;

/** Driveの画面から、直接入れる。projectは、入れる先のプロジェクトの、URLの名前。 */
export const addImageSchema = startImageSchema.safeExtend({ project: z.string().min(1).max(100) });
export type AddImage = z.input<typeof addImageSchema>;

/** 元の画像と、縮小版と、見本の送り先。 */
export interface StartedImage {
  upload: Upload;
  small: Upload | null;
  thumb: Upload | null;
}

// ---- 見る、片付ける ----

export const FILE_KINDS = ['image', 'recording'] as const;
export type FileKind = (typeof FILE_KINDS)[number];

/** 一度に調べたり、片付けたりできるファイルの数。 */
export const FILES_AT_ONCE = 100;
export const filesSchema = z.strictObject({
  ids: z.array(z.uuid()).min(1).max(FILES_AT_ONCE),
});

/** 一覧に出すものを絞る。projectは、URLの名前。monthは「2027-01」の形で、timeZoneでの月。 */
export const listFilesSchema = z.object({
  in: z.enum(['kept', 'unlinked', 'trash']).default('kept'),
  project: z.string().min(1).max(100).optional(),
  kind: z.enum(FILE_KINDS).optional(),
  month: z
    .string()
    .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/)
    .optional(),
  timeZone: z.string().max(100).default('UTC'),
  after: z.string().max(100).optional(),
});
export type ListFiles = z.input<typeof listFilesSchema>;

/** ファイルを出しているノート。pathは、Notesの画面のURLの、アドレスより後ろ。 */
export interface FileLink {
  title: string;
  path: string;
}

export interface StoredFile {
  id: string;
  kind: FileKind;
  name: string;
  /** 縮小版と見本も合わせた大きさ。 */
  size: number;
  /** 録音の長さ（秒）。画像ならnull。 */
  seconds: number | null;
  createdAt: string;
  /** 削除したプロジェクトのものならnull。 */
  project: { slug: string; name: string } | null;
  links: FileLink[];
  /** ごみ箱に入っていれば、完全に消える日時。 */
  purgeAt: string | null;
  /** ごみ箱に入れたり、元に戻したりできるか。録音は、ごみ箱に入れず、ノートで消す。 */
  mayTrash: boolean;
  /** 一覧に並べる見本のURL。録音ならnull。 */
  thumbUrl: string | null;
}

/** 1つのファイルの画面。urlは元のファイルを開くもので、downloadUrlは保存するもの。 */
export interface StoredFileDetail extends StoredFile {
  type: string;
  /** 縮小版のURL。録音ならnull。 */
  smallUrl: string | null;
  url: string;
  downloadUrl: string;
  /** このファイルの大きさを、だれの枠から引いているか。いなければnull。 */
  owner: { displayName: string; isMe: boolean } | null;
}

export interface StoredFileList {
  files: StoredFile[];
  /** 続きがあれば、次に渡す値。つながっていないものを探している途中では、filesが空でも続きがある。 */
  next: string | null;
}

/** ファイルのある月。新しい順。 */
export type FileMonths = string[];

/** 参加しているプロジェクト。入れたものは、参加している人がだれでも見られる。 */
export interface FileHome {
  slug: string;
  name: string;
  memberCount: number;
}

/** 1人の容量の枠。ほかの人のプロジェクトに入れた分も、自分の枠から引く。 */
export interface StorageUse {
  /** 使っている大きさ。ごみ箱の分も含む。 */
  used: number;
  trashed: number;
  limit: number;
}
