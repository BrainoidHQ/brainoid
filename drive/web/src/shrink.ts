import {
  FILE_BYTES_MAX,
  IMAGE_TYPES,
  SMALL_BYTES_MAX,
  SMALL_SIDE,
  type StartImage,
  THUMB_BYTES_MAX,
  THUMB_SIDE,
} from '@brainoid/drive/contract';
import { Explained } from '@brainoid/shared-web/api.ts';

/** 画像を、送る前に縮めるところ。Notesの画面も使う。 */

/** 入れられない画像。やり直しても変わらない。messageは、画面にそのまま出せる。 */
export class UnusableImage extends Explained {}

type ImageType = StartImage['type'];
type SmallType = NonNullable<StartImage['small']>['type'];

/** ブラウザーが種類を教えてくれないことがあるので、名前からも決める。 */
const TYPES: Record<string, ImageType> = {
  avif: 'image/avif',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

function typeOf({ name, type }: File): ImageType | null {
  const known = IMAGE_TYPES.find((one) => one === type);
  // ほかの種類だとわかっているものは、名前が画像でも預からない。
  return known ?? (type ? null : (TYPES[name.split('.').at(-1)?.toLowerCase() ?? ''] ?? null));
}
/** 貼り付けたり、落としたりしたものの中の、画像のつもりのファイル。 */
export const imagesIn = (data: DataTransfer): File[] =>
  [...data.files].filter((file) => file.type.startsWith('image/') || typeOf(file) !== null);

/** 読み込む前にわかる、入れられない理由。入れられそうならnull。 */
export function checkImage(file: File): string | null {
  if (!typeOf(file)) return 'JPEG、PNG、GIF、WebP、AVIF、HEICの画像を選んでください';
  if (!file.size) return '空のファイルです';
  if (file.size <= FILE_BYTES_MAX) return null;
  return `ファイルが大きすぎます。1ファイル${FILE_BYTES_MAX / 1024 / 1024}MBまでです`;
}

/** 送る前に整えた画像。smallがnullなら、元の画像をそのまま見せる。 */
export interface Prepared {
  file: File;
  type: ImageType;
  small: { blob: Blob; type: SmallType } | null;
  /** 一覧に並べる見本（JPEG）。 */
  thumb: Blob | null;
}

/** 縮小版を作る。撮影した場所などの情報は、ここで消える。 */
export async function prepareImage(file: File): Promise<Prepared> {
  const problem = checkImage(file);
  const type = typeOf(file);
  if (problem || !type) throw new UnusableImage(problem ?? '');
  const canvas = await draw(file);
  // 動くものを縮めると、止まってしまう。
  const isMoving = type === 'image/gif' && file.size <= SMALL_BYTES_MAX;
  const small = isMoving ? null : await encode(canvas, type);
  const thumb = await sample(canvas);
  // Safariに残さないと、続けて何枚も入れたときに、メモリが足りなくなる。
  canvas.width = 0;
  return { file, type, small, thumb };
}

/** 一覧に並べるために、真ん中を四角く切り取る。 */
async function sample(from: HTMLCanvasElement): Promise<Blob | null> {
  const side = Math.min(from.width, from.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.min(side, THUMB_SIDE);
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.imageSmoothingQuality = 'high';
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  const [left, top] = [(from.width - side) / 2, (from.height - side) / 2];
  context.drawImage(from, left, top, side, side, 0, 0, canvas.width, canvas.height);
  const blob = await toBlob(canvas, 'image/jpeg', 0.8);
  canvas.width = 0;
  return blob && blob.size <= THUMB_BYTES_MAX ? blob : null;
}

async function draw(file: File): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => {
      throw new UnusableImage(
        'このブラウザでは開けない形式です。JPEGかPNGに変換してから、もう一度選択してください',
      );
    });
    const { width, height } = sizeFor(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context)
      throw new UnusableImage(
        '画像を縮小できませんでした。ほかのタブやアプリを閉じてから、もう一度試してください',
      );
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, width, height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 縦に長い画面の写しは、短いほうの辺にも文字を読める幅を残す。 */
const SHORT_SIDE = 800;
const LONGEST_SIDE = 8000;

function sizeFor(width: number, height: number) {
  const [short, long] = width < height ? [width, height] : [height, width];
  const scale = Math.min(
    1,
    Math.max(SMALL_SIDE / long, Math.min(SHORT_SIDE / short, LONGEST_SIDE / long)),
  );
  const shrink = (side: number) => Math.max(1, Math.round(side * scale));
  return { width: shrink(width), height: shrink(height) };
}

/** WebPを作れないブラウザー（Safari）は、代わりにPNGを返す。写真には大きすぎるので、透けなければJPEGにする。 */
async function encode(canvas: HTMLCanvasElement, from: ImageType): Promise<Prepared['small']> {
  const first = await toBlob(canvas, 'image/webp', 0.9);
  if (fits(first) && (first.type === 'image/webp' || !isOpaque(canvas, from))) return ready(first);
  const context = canvas.getContext('2d');
  if (context) {
    // JPEGでは、透けるところが黒くなる。
    context.globalCompositeOperation = 'destination-over';
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  for (const quality of [0.9, 0.7]) {
    const blob = await toBlob(canvas, 'image/jpeg', quality);
    if (fits(blob)) return ready(blob);
  }
  throw new UnusableImage(
    '画像を縮小できませんでした。サイズを小さくしてから、もう一度選択してください',
  );
}

const fits = (blob: Blob | null): blob is Blob => blob !== null && blob.size <= SMALL_BYTES_MAX;
const ready = (blob: Blob) => ({ blob, type: blob.type as SmallType });
const toBlob = (canvas: HTMLCanvasElement, type: SmallType, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

function isOpaque(canvas: HTMLCanvasElement, from: ImageType): boolean {
  if (['image/jpeg', 'image/heic', 'image/heif'].includes(from)) return true;
  const pixels = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
  if (!pixels) return false;
  for (let index = 3; index < pixels.length; index += 4) if (pixels[index] !== 255) return false;
  return true;
}
