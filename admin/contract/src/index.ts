import { PAUSABLE, PEOPLE_VIEWS } from '@brainoid/account-contract';
import type { PublicConfig } from '@brainoid/shared-contract';
import { z } from 'zod';

/** 管理画面だけの、APIと画面の約束。見せるものの形は、持ち主の製品の約束にある。 */

/** 管理画面が、起動したときに受け取るもの。 */
export interface AdminConfig extends Pick<PublicConfig, 'urls' | 'contactEmail' | 'usesBalance'> {
  /** Brainoid Plusがあるか。 */
  hasPlus: boolean;
}

export const findPeopleSchema = z.strictObject({
  view: z.enum(PEOPLE_VIEWS),
  /** 名前、ユーザー名、メールアドレスの一部か、ログに残った番号。空なら全員。 */
  query: z.string().trim().max(200),
});

export const STOP_REASON_MAX = 500;
const stopReasonSchema = z
  .string()
  .trim()
  .min(1, '停止する理由を入力してください')
  .max(STOP_REASON_MAX, `理由は${STOP_REASON_MAX}文字までです`);
/** 止められた本人に見せる。 */
export const stopPersonSchema = z.strictObject({ reason: stopReasonSchema });

/** ノートの一般公開を止める理由。プロジェクトの参加者にも見せる。 */
export const stopPublicationSchema = z.strictObject({ reason: stopReasonSchema });

export const pausableSchema = z.enum(PAUSABLE);

/** 全員をログアウトさせたときの、切れたログインの数。 */
export interface SignedOut {
  count: number;
}
