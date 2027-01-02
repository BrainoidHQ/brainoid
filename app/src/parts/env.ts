import {
  addressShape,
  administrationShape,
  balanceShape,
  paymentShape,
  plusShape,
  providerShape,
  signInShape,
  signupShape,
  withoutEmulatorInProduction,
  withoutStandIn,
  withSafeAddresses,
  withWholePayment,
} from '@brainoid/account-core';
import { filesShape, withoutLocalFiles } from '@brainoid/drive-core';
import { askingShape, withWholeQueue } from '@brainoid/notes-core';
import { publicShape, serverShape, siteShape, withCloudRun } from '@brainoid/shared-server';
import { z } from 'zod';

/** 動かすプログラムごとに、受け取る設定を決める。1つずつの意味は、持ち主の製品の env.ts にある。 */

/** 画面とAPIのサーバー。Notes、Account、Driveが、ここで一緒に動く。 */
const serverSchema = z.object({
  ...serverShape,
  ...publicShape,
  ...siteShape,
  ...addressShape,
  ...signInShape,
  ...signupShape,
  ...balanceShape,
  ...plusShape,
  ...paymentShape,
  ...filesShape,
  ...askingShape,
  /** 画面がつなぎに行く、同期サーバーのURL。 */
  SYNC_URL: z.url({ protocol: /^wss?$/ }),
});
export type ServerEnv = z.infer<typeof serverSchema>;

export function parseServerEnv(source: NodeJS.ProcessEnv): ServerEnv {
  const env = serverSchema.parse(withCloudRun(source));
  return withWholeQueue(
    withoutLocalFiles(
      withSafeAddresses(withoutEmulatorInProduction(withWholePayment(withoutStandIn(env)))),
    ),
  );
}

/** 同期サーバー。 */
const syncSchema = z.object({
  ...serverShape,
  ...publicShape,
  ...administrationShape,
  ...providerShape,
});
export type SyncEnv = z.infer<typeof syncSchema>;

export const parseSyncEnv = (source: NodeJS.ProcessEnv): SyncEnv =>
  syncSchema.parse(withCloudRun(source));

/** 掃除のジョブ。データベースがこの大きさ（GB）を超えたら知らせる。 */
const purgeSchema = z.object({
  ...filesShape,
  ...plusShape,
  DATABASE_ALERT_GB: z.coerce.number().positive().default(20),
});

export const parsePurgeEnv = (source: NodeJS.ProcessEnv) => purgeSchema.parse(source);
