import type { Hono } from 'hono';
import { CloudStorage, STORAGE_ORIGIN } from './cloud.ts';
import { Drive, type LimitOf, type Queryable } from './drive.ts';
import { LocalStorage } from './local.ts';
import type { Shelf } from './schema.ts';
import type { FileStorage } from './storage.ts';

export {
  Drive,
  FileExists,
  findFiles,
  handOverFiles,
  listFiles,
  listMonths,
  listProjectFiles,
  type NewFile,
  type Reach,
  removeFiles,
  removeOldTrash,
  removeProjectFiles,
  removeTrashOf,
  removeUnfinishedFiles,
  restoreFile,
  StorageFull,
  type StoredFile,
  sizeOf,
  TRASH_DAYS,
  trashFile,
  usedBy,
  type Wanted,
} from './drive.ts';
export type { Shelf } from './schema.ts';
export type { FileSource, FileStorage } from './storage.ts';

const GB = 1024 ** 3;

export interface DriveSettings {
  /** Cloud Storageのバケット。書いていないものは、預からない。 */
  buckets?: Partial<Record<Shelf, string | undefined>>;
  /** 手元と試験で使う、このPCの中のフォルダ。 */
  folder?: string | undefined;
  /** 1人が入れておける、合わせた大きさ（GB）。人によって違うなら、そのつど聞く。だれが広いかは、呼ぶ側が決める。 */
  gbPerPerson?: number | ((db: Queryable, userId: string) => Promise<number>);
}

export interface OpenedDrive {
  drive: Drive;
  /** 画面が、中身を直接やりとりする相手。同じサーバーならnull。 */
  origin: string | null;
  /** このPCの中に置くときだけ要る、中身を受け渡す道。 */
  routes: Hono | null;
}

/** 手元の置き場の、中身を受け渡す道を置くところ。 */
export const LOCAL_FILES = '/local-files';

/** 置き場の設定がなければnull。ファイルに関わるものは、画面に何も出なくなる。 */
export function openDrive({
  buckets = {},
  folder,
  gbPerPerson = 1,
}: DriveSettings): OpenedDrive | null {
  const gbOf = typeof gbPerPerson === 'number' ? async () => gbPerPerson : gbPerPerson;
  const limitOf: LimitOf = async (db, userId) => (await gbOf(db, userId)) * GB;
  const clouds: Partial<Record<Shelf, FileStorage>> = {};
  if (buckets.recordings) clouds.recordings = new CloudStorage(buckets.recordings);
  if (buckets.images) clouds.images = new CloudStorage(buckets.images);
  if (Object.keys(clouds).length) {
    return { drive: new Drive(clouds, limitOf), origin: STORAGE_ORIGIN, routes: null };
  }
  if (!folder) return null;
  const local = new LocalStorage(folder, `/api${LOCAL_FILES}`);
  const drive = new Drive({ recordings: local, images: local }, limitOf);
  return { drive, origin: null, routes: local.routes() };
}
export { type FilesEnv, filesShape, withoutLocalFiles } from './env.ts';
export { fileNotFound, imageDrive, needDrive, reportUnerased, storageFull } from './refusing.ts';
