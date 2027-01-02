import { hasPlus } from '@brainoid/account';
import type { PublicConfig } from '@brainoid/contract';
import type { DriveSettings } from '@brainoid/drive';
import type { FilesEnv, ServerEnv } from '../env.ts';

/** ファイルの置き場と、1人ごとの広さ。会費（Brainoid Plus）の人は、広く使える。 */
export const driveSettings = (env: FilesEnv): DriveSettings => ({
  buckets: { recordings: env.RECORDINGS_BUCKET, images: env.IMAGES_BUCKET },
  folder: env.FILES_DIR,
  gbPerPerson: async (db, userId) =>
    env.STORAGE_GB_WITH_PLUS !== undefined && (await hasPlus(db, userId))
      ? env.STORAGE_GB_WITH_PLUS
      : env.STORAGE_GB_PER_PERSON,
});

/** 画面で、Plusの説明に使う、会費と大きさ。 */
export const plusOffer = (env: FilesEnv & Pick<ServerEnv, 'PLUS_YEN'>): PublicConfig['plus'] =>
  env.STORAGE_GB_WITH_PLUS === undefined
    ? null
    : { yen: env.PLUS_YEN, gb: env.STORAGE_GB_WITH_PLUS, freeGb: env.STORAGE_GB_PER_PERSON };
