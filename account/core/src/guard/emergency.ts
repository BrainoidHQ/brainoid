import type { Pausable } from '@brainoid/account-contract';
import type { Database } from '@brainoid/shared-server';
import { alarm } from '@brainoid/shared-server';
import { eq } from 'drizzle-orm';
import { publish } from '../bus.ts';
import { endEveryConnection, endEveryLogin } from '../index.ts';
import { pauses } from '../people/schema.ts';

/**
 * 管理画面の「緊急」でできること。問題が起きたときに、機能を1つずつ止めて戻し、全員をログアウトさせる。
 * デプロイもOpenTofuも要らず、数秒で効く。どれも、何も消さない。
 *
 * したことは、必ずSlackにも届く。1人で運営していると、ほかに気づく人がいないので。
 */

const NAMES: Record<Pausable, string> = {
  ai: 'AI',
  outside: '外部のAIとの連携',
  signup: '新規登録',
  payments: 'カードでの支払い',
  files: 'ファイルの追加',
  public: '公開ノート',
  service: 'サービス全体',
};
const NOT_YOU =
  '心当たりがない場合は、管理画面を使えるGoogleアカウントが乗っ取られている可能性があります。手順書の「An administrator account is taken over」を開いてください';

/** 止める。動いているAIの仕事は、続けてよいかを確かめるたびに（notes/core/src/projects/access.ts）、これを見て止まる。 */
export async function pause(db: Database, operatorId: string, what: Pausable): Promise<void> {
  const isNew = await db.transaction(async (tx) => {
    const added = await tx
      .insert(pauses)
      .values({ what, pausedBy: operatorId })
      .onConflictDoNothing()
      .returning({ what: pauses.what });
    if (!added.length) return false;
    if (what === 'service') await publish(tx, { type: 'everyone' });
    return true;
  });
  if (isNew) {
    alarm('emergency', `「緊急」のページから、${NAMES[what]}を停止しました。${NOT_YOU}`, {
      operatorId,
    });
  }
}

export async function resume(db: Database, operatorId: string, what: Pausable): Promise<void> {
  const removed = await db.delete(pauses).where(eq(pauses.what, what)).returning();
  if (removed.length) {
    alarm('emergency', `「緊急」のページから、${NAMES[what]}を再開しました。${NOT_YOU}`, {
      operatorId,
    });
  }
}

/**
 * 全員をログアウトさせる。ログインの情報が漏れたおそれがあるときに使う。ログインし直せば、そのまま使える。
 * 外部のAIとの連携も解除する。盗んだログインで連携されていたら、ログアウトさせても、ノートを読み続けられるので。
 */
export async function signEveryoneOut(db: Database, operatorId: string): Promise<number> {
  const count = await db.transaction(async (tx) => {
    const ended = await endEveryLogin(tx);
    await endEveryConnection(tx);
    await publish(tx, { type: 'everyone' });
    return ended;
  });
  alarm(
    'emergency',
    `「緊急」のページから全員をログアウトさせ、外部のAIとの連携も解除しました。${NOT_YOU}`,
    {
      operatorId,
      count,
    },
  );
  return count;
}
