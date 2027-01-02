import { AppError, log } from '@brainoid/shared-server';
import type { Drive, StorageFull } from './index.ts';

/** ファイルのことで、断るときの伝え方。 */

export function needDrive(files: { drive: Drive | null } | null): Drive {
  if (files?.drive) return files.drive;
  throw new AppError('not_found', 'このサーバーにはファイルを保存できません');
}

export function imageDrive(files: { drive: Drive | null } | null): Drive {
  const drive = needDrive(files);
  if (drive.holds('images')) return drive;
  throw new AppError('not_found', 'このサーバーには画像を保存できません');
}

export function storageFull({ left }: StorageFull): AppError {
  const mb = Math.floor(left / 1024 / 1024);
  return new AppError(
    'storage_full',
    `容量がいっぱいのため、追加できません（残り${mb}MB）。不要な画像や録音を削除すると、再び追加できます`,
  );
}

/** 見られない人には、あるかどうかも教えない。 */
export const fileNotFound = () =>
  new AppError(
    'not_found',
    'ファイルが見つかりません。削除されたか、アクセスできないプロジェクトのファイルです',
  );

export const reportUnerased = (err: unknown, fileId: string) =>
  log.error({ err, fileId }, 'ファイルの本体を削除できませんでした。あとで再試行します');
