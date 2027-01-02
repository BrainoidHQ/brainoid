import type { Queryable } from '@brainoid/shared-server';
import { eq } from 'drizzle-orm';
import {
  type Cashier,
  closeAccount,
  endAllConnections,
  endAllLogins,
  endPayment,
  type Identity,
} from '../index.ts';
import { cutLogins } from '../login/signing-out.ts';
import { users } from './schema.ts';
import { retireUsernames } from './usernames.ts';

/**
 * 利用者を消す。どの端末のログインも、外部のアプリとの連携も切る。
 * 退会の取引の中で、製品の側の片付けが済んでから呼ぶ。
 */
export async function eraseUser(
  tx: Queryable,
  cashier: Cashier | null,
  identity: Identity,
  userId: string,
): Promise<void> {
  await retireUsernames(tx, userId);
  await tx.delete(users).where(eq(users.id, userId));
  await cutLogins(tx, (inner) => endAllLogins(inner, identity.uid));
  await endAllConnections(tx, identity.uid);
  // 取り消せないので、ほかのことが済んでから頼む。止められなければ、退会そのものをやめる。
  await endPayment(tx, cashier, userId);
  // 増減の記録は、だれのものかがすぐにはわからない形で残る。登録し直しても、お試しを2度は渡さない。
  await closeAccount(tx, userId);
}
