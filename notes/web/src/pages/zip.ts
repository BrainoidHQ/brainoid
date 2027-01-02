/** 選んだzipの中の、1つのファイル。中身は、読むときに取り出すので、大きなzipでもメモリを使わない。 */
export interface ZipEntry {
  path: string;
  /** 取り出したあとの大きさ。 */
  size: number;
  modifiedAt: number;
  read(): Promise<Blob>;
}

const END = 0x06054b50;
const ENTRY = 0x02014b50;
/** 終わりの印のあとには、65,535バイトまでの説明が付くことがある。 */
const END_BYTES = 22;
const COMMENT_MAX = 65_535;

/**
 * zipの一覧を読む。仕様：https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT
 * 4GBか65,535個を超えるzipと、パスワードの付いたzipは読めない。
 */
export async function readZip(zip: Blob): Promise<ZipEntry[]> {
  const from = Math.max(0, zip.size - END_BYTES - COMMENT_MAX);
  const tail = await viewOf(zip, from, zip.size);
  let end = tail.byteLength - END_BYTES;
  while (end >= 0 && tail.getUint32(end, true) !== END) end--;
  if (end < 0) throw new Error('zipではありません');
  const count = tail.getUint16(end + 10, true);
  const size = tail.getUint32(end + 12, true);
  const start = tail.getUint32(end + 16, true);
  if (count === 0xffff || start === 0xffffffff) throw new Error('zipが大きすぎます');

  const list = await viewOf(zip, start, start + size);
  const entries: ZipEntry[] = [];
  for (let index = 0, at = 0; index < count; index++) {
    if (list.getUint32(at, true) !== ENTRY) throw new Error('zipが壊れています');
    const flags = list.getUint16(at + 8, true);
    const nameLength = list.getUint16(at + 28, true);
    const name = new Uint8Array(list.buffer, list.byteOffset + at + 46, nameLength);
    const path = decodeName(name, (flags & 0x800) !== 0);
    const entry = {
      method: list.getUint16(at + 10, true),
      bytes: list.getUint32(at + 20, true),
      start: list.getUint32(at + 42, true),
      isLocked: (flags & 1) !== 0,
    };
    if (!path.endsWith('/')) {
      entries.push({
        path,
        size: list.getUint32(at + 24, true),
        modifiedAt: readTime(list.getUint16(at + 14, true), list.getUint16(at + 12, true)),
        read: () => extract(zip, entry),
      });
    }
    at += 46 + nameLength + list.getUint16(at + 30, true) + list.getUint16(at + 32, true);
  }
  return entries;
}

interface Packed {
  method: number;
  bytes: number;
  start: number;
  isLocked: boolean;
}

async function extract(zip: Blob, { method, bytes, start, isLocked }: Packed): Promise<Blob> {
  if (isLocked || (method !== 0 && method !== 8)) throw new Error('展開できないファイルです');
  const head = await viewOf(zip, start, start + 30);
  const from = start + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const packed = zip.slice(from, from + bytes);
  if (method === 0) return packed;
  return new Response(packed.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
}

const viewOf = async (zip: Blob, from: number, to: number) =>
  new DataView(await zip.slice(from, to).arrayBuffer());

/** Windowsの古いzipは、日本語の名前をShift_JISで書き、そのことを書き残さない。 */
function decodeName(name: Uint8Array<ArrayBuffer>, isUtf8: boolean): string {
  try {
    return new TextDecoder('utf-8', { fatal: !isUtf8 }).decode(name);
  } catch {
    return new TextDecoder('shift_jis').decode(name);
  }
}

const readTime = (date: number, time: number): number =>
  new Date(
    1980 + (date >> 9),
    ((date >> 5) & 15) - 1,
    date & 31,
    time >> 11,
    (time >> 5) & 63,
    (time & 31) * 2,
  ).getTime();
