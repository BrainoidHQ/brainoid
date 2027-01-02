import { type Mode, optional } from '@brainoid/shared-server';
import { z } from 'zod';

const bucketName = z.string().regex(/^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/);

/** ファイルの置き場（drive/core）。どれも空なら、ファイルに関わるものは、何も出なくなる。 */
export const filesShape = {
  /** 録音を置く、Cloud Storageのバケット。消したものを控えに残さない設定にする。 */
  RECORDINGS_BUCKET: optional(bucketName),
  /** ノートに入れた画像を置く、Cloud Storageのバケット。 */
  IMAGES_BUCKET: optional(bucketName),
  /** 手元と試験で使う、このPCの中のフォルダ。APIとAIのサーバーで、同じ場所にする。 */
  FILES_DIR: optional(z.string()),
};
export type FilesEnv = z.infer<z.ZodObject<typeof filesShape>>;

/** Cloud Runの中のファイルは、いつ消えるかわからない。気づかずに録音や画像を置かないようにする。 */
export function withoutLocalFiles<T extends FilesEnv & { NODE_ENV: Mode }>(env: T): T {
  if (env.NODE_ENV === 'production' && env.FILES_DIR) {
    throw new Error(
      '本番環境では FILES_DIR を設定できません。RECORDINGS_BUCKET と IMAGES_BUCKET を使ってください',
    );
  }
  return env;
}
