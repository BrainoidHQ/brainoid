import type { Hono } from 'hono';
import { CloudStorage, STORAGE_ORIGIN } from './cloud.ts';
import { Drive } from './drive.ts';
import { LocalStorage } from './local.ts';

export {
  Drive,
  forgetUploader,
  type NewFile,
  removeFiles,
  removeProjectFiles,
  removeUnfinishedFiles,
} from './drive.ts';
export type { FileSource, FileStorage } from './storage.ts';

export interface DriveSettings {
  /** Cloud Storageのバケット。 */
  bucket?: string | undefined;
  /** 手元と試験で使う、このPCの中のフォルダ。 */
  folder?: string | undefined;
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
export function openDrive({ bucket, folder }: DriveSettings): OpenedDrive | null {
  if (bucket) {
    return { drive: new Drive(new CloudStorage(bucket)), origin: STORAGE_ORIGIN, routes: null };
  }
  if (!folder) return null;
  const local = new LocalStorage(folder, `/api${LOCAL_FILES}`);
  return { drive: new Drive(local), origin: null, routes: local.routes() };
}
