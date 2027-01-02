import type { SignInProvider } from '@brainoid/shared-contract';
import { z } from 'zod';

/** ログインについて、APIと画面が共有する約束。 */

/** Accountの画面が、ログインのサービスを開くために使う。 */
export interface SignInServices {
  apiKey: string;
  authDomain: string;
  projectId: string;
  /** ログインの画面に出すサービス。1つはある。 */
  providers: SignInProvider[];
  /** 手元の開発でだけ入る。本番のAPIは、この値があると起動しない。 */
  emulatorUrl: string | null;
}

/** サービスでのログインが済んだことを示す、Identity Platformの通行証。 */
export const signInTokenSchema = z.object({ token: z.string().min(1).max(8_000) });

/** ログインしている端末。 */
export interface LoginDevice {
  id: string;
  /** 「iPhoneのSafari」など。 */
  name: string;
  signedInAt: string;
  seenAt: string;
  /** いま見ている端末か。 */
  isCurrent: boolean;
}
