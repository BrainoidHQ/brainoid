import { USAGE_DAYS } from '@brainoid/account-contract';
import type { Database } from '@brainoid/shared-server';
import { alarm } from '@brainoid/shared-server';
import { and, eq, exists, lt, notExists, or, sql } from 'drizzle-orm';
import { countMismatches, expireCredits, purgeLogins } from './index.ts';
import { today } from './limits/writing.ts';
import { dailyRefusals, dailyWriting, users } from './people/schema.ts';
import { endSuspensions } from './people/users.ts';

/** 使っていないログインと、見分けるための数を消し、期限の過ぎた残高を片付ける。消したログインの数を返す。 */
export async function purgeAccounts(db: Database, now: Date): Promise<{ logins: number }> {
  // 承認したエージェントが、本人が来るのを待たずに、また働けるようにする。
  await endSuspensions(db);
  // 長く使っていない端末のログインと、登録しないまま離れた人のメールアドレスなど。
  const logins = await purgeLogins(db, now, (uid) =>
    exists(db.select({ id: users.id }).from(users).where(eq(users.authUid, uid))),
  );

  // だれが多く使ったかを見分けるためだけのもの。見分けるのに要る日数より長くは残さない。
  const firstDay = sql`${today} - ${USAGE_DAYS - 1}::int`;
  await db.delete(dailyRefusals).where(lt(dailyRefusals.day, firstDay));
  const writer = db.select({ id: users.id }).from(users).where(eq(users.id, dailyWriting.userId));
  // 退会した人の今日の分は、登録し直したときに数えるので、日付が変わるまで残す。
  const isOver = and(lt(dailyWriting.day, today), notExists(writer));
  await db.delete(dailyWriting).where(or(lt(dailyWriting.day, firstDay), isOver));
  // 期限が過ぎた残高は、もう使えない。使わないまま消えたことを、増減の記録に残す。
  await expireCredits(db);
  const mismatches = await countMismatches(db);
  if (mismatches > 0) {
    alarm(
      'balance',
      `AIの残高が増減の記録と一致しないアカウントが${mismatches}件あります。データベースが直接書き換えられたか、計算に不具合があります。手順書の「The balances do not add up」に従って調べてください`,
      { mismatches },
    );
  }
  return { logins };
}
