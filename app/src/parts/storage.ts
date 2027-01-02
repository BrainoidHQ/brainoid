import type { PlusEnv } from '@brainoid/account-core';
import { hasPlus } from '@brainoid/account-core';
import type { DriveSettings, FilesEnv } from '@brainoid/drive-core';

/** ファイルの置き場と、1人ごとの広さ。会費（Brainoid Plus）の人は、広く使える。 */
export const driveSettings = (env: FilesEnv & PlusEnv): DriveSettings => ({
  buckets: { recordings: env.RECORDINGS_BUCKET, images: env.IMAGES_BUCKET },
  folder: env.FILES_DIR,
  gbPerPerson: async (db, userId) =>
    env.STORAGE_GB_WITH_PLUS !== undefined && (await hasPlus(db, userId))
      ? env.STORAGE_GB_WITH_PLUS
      : env.STORAGE_GB_PER_PERSON,
});
