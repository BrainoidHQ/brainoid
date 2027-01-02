import type {
  AccountNotice,
  CreateCoupon,
  CreatedCoupon,
  PersonUsage,
  Plus,
  UsedCoupon,
  Withdrawal,
} from '@brainoid/account-contract';
import type { StartedImage, StorageUse } from '@brainoid/drive-contract';
import { type PlusOffer, type PublicConfig, plusBenefits } from '@brainoid/shared-contract';

import { describe, expect, it } from 'vitest';
import {
  alice,
  bob,
  call,
  createBlankProject,
  database,
  expectError,
  manage,
  ok,
  type Person,
  startApi,
  useApi,
} from '../../../app/test/setup.ts';

useApi();

const GB = 1024 ** 3;

async function coupon(months: number, change: Partial<CreateCoupon> = {}): Promise<CreatedCoupon> {
  await ok(call(alice, 'POST', '/session'));
  const input = { memo: '', yen: 0, months, people: 1, ...change };
  return ok(manage<CreatedCoupon>('POST', '/coupons', input));
}
const apply = (who: Person, { token }: { token: string }) =>
  call<UsedCoupon>(who, 'POST', '/account/coupons/apply', { token });
const give = async (who: Person, months: number) => ok(apply(who, await coupon(months)));

const plus = async (who: Person) => (await ok(call<Plus>(who, 'GET', '/account/plus'))).endsAt;
const limitOf = async (who: Person, api?: ReturnType<typeof startApi>) =>
  (await ok(call<StorageUse>(who, 'GET', '/files/use', undefined, api))).limit;
const notice = async (who: Person) =>
  (await ok(call<{ notice: AccountNotice | null }>(who, 'GET', '/account/notice'))).notice;

/** Plusの終わりを、いまからの時間で決める。 */
const endIn = (interval: string) =>
  database.pool.query('update account.accounts set plus_until = now() + $1::interval', [interval]);
/** 日本時間の日付で数えた、nか月後。 */
async function monthsLater(months: number, from = 'now()'): Promise<number> {
  const { rows } = await database.pool.query(
    `select ((${from} at time zone 'Asia/Tokyo') + make_interval(months => $1))
       at time zone 'Asia/Tokyo' as at from (select max(plus_until) as plus_until from account.accounts) as t`,
    [months],
  );
  return rows[0].at.getTime();
}
const near = (iso: string | null, at: number) =>
  expect(Math.abs(Date.parse(iso ?? '') - at)).toBeLessThan(60_000);

describe('クーポンで、Plusを無料で使う', () => {
  it('登録していない人も、すぐにPlusで始められる。30GBまで入れられる', async () => {
    const used = await give(bob, 3);
    expect(used).toMatchObject({ yen: 0, months: 3 });
    near(used.plus.endsAt, await monthsLater(3));
    expect(await plus(bob)).toBe(used.plus.endsAt);
    expect(await limitOf(bob)).toBe(30 * GB);
    // ほかの人は、無料のまま。
    expect(await plus(alice)).toBeNull();
    expect(await limitOf(alice)).toBe(GB);
  });

  it('使い始めてから、いつでも使える。残高と両方もらえるクーポンもある', async () => {
    await ok(call(alice, 'POST', '/session'));
    const both = await coupon(1, { yen: 500 });
    expect(await ok(apply(alice, both))).toMatchObject({
      yen: 500,
      months: 1,
      balanceYen: 1_750,
      plus: { isActive: true, endsAt: expect.any(String), payment: null, hasReceipts: false },
    });
  });

  it('使っている途中なら、いまの終わりから延びる。1枚を2度押しても、1回分', async () => {
    await give(bob, 1);
    const more = await coupon(3);
    const end = await monthsLater(3, 'plus_until');
    const [first] = await Promise.all([apply(bob, more), apply(bob, more), apply(bob, more)]);
    near((await ok(Promise.resolve(first))).plus.endsAt, end);
    near(await plus(bob), end);
  });

  it('終わったあとに使うと、その日から数える', async () => {
    await give(bob, 1);
    await endIn('-40 days');
    near((await give(bob, 1)).plus.endsAt, await monthsLater(1));
  });

  it('先の12か月を超えるクーポンは、使わずに断る。あとから使える', async () => {
    await give(bob, 6);
    await give(bob, 6);
    const until = await plus(bob);
    const more = await coupon(1, { yen: 500 });
    await expectError(apply(bob, more), 409, 'coupon_too_long');
    expect(await plus(bob)).toBe(until);
    await endIn('10 months');
    await ok(apply(bob, more));
  });

  it('退会して登録し直しても、同じクーポンは使えない', async () => {
    const shared = await coupon(1, { people: 5 });
    const { plus } = await ok(apply(bob, shared));
    expect(await ok(call<Withdrawal>(bob, 'GET', '/account/withdrawal'))).toMatchObject({
      plusUntil: plus.endsAt,
      isPaying: false,
    });
    await ok(call(bob, 'DELETE', '/account'));
    await expectError(apply(bob, shared), 410, 'coupon_invalid');
    await give(bob, 1);
  });
});

describe('Plusが終わる', () => {
  it('無料に戻る。入れたものは消えず、1GBを超えている間は、新しく入れられない', async () => {
    await give(alice, 1);
    const { slug } = await createBlankProject(alice, 'Notes');
    const start = () =>
      call<StartedImage>(alice, 'POST', `/projects/${slug}/images`, {
        id: crypto.randomUUID(),
        name: '写真.jpg',
        type: 'image/jpeg',
        size: 190 * 1024 ** 2,
        small: { type: 'image/webp', size: 1024 },
      });
    for (let n = 0; n < 7; n++) await ok(start());
    await endIn('-1 second');
    expect(await plus(alice)).toBeNull();
    const use = await ok(call<StorageUse>(alice, 'GET', '/files/use'));
    expect(use).toMatchObject({ limit: GB, used: 7 * (190 * 1024 ** 2 + 1024) });
    await expectError(start(), 413, 'storage_full');
  });

  it('7日前からと、終わったときに、1度ずつ知らせる。残高の知らせとは別に覚える', async () => {
    await give(bob, 1);
    expect(await notice(bob)).toBeNull();
    await endIn('6 days');
    expect(await notice(bob)).toBe('plusEnding');
    await ok(call(bob, 'DELETE', '/account/notice/low'));
    expect(await notice(bob)).toBe('plusEnding');
    await ok(call(bob, 'DELETE', '/account/notice/plusEnding'));
    expect(await notice(bob)).toBeNull();

    // 見た日より、あとに終わった。
    await database.pool.query(
      "update account.accounts set plus_seen_at = now() - interval '6 days'",
    );
    await endIn('-1 hour');
    expect(await notice(bob)).toBe('plusEnded');
    await ok(call(bob, 'DELETE', '/account/notice/plusEnded'));
    expect(await notice(bob)).toBeNull();
    // 延ばすと、次の終わりの前に、また知らせる。
    await give(bob, 1);
    expect(await notice(bob)).toBeNull();
    await database.pool.query(
      "update account.accounts set plus_seen_at = now() - interval '20 days'",
    );
    await endIn('1 day');
    expect(await notice(bob)).toBe('plusEnding');
    await expectError(call(bob, 'DELETE', '/account/notice/other'), 404, 'not_found');
  });

  it('終わってから1か月たった人には、もう知らせない', async () => {
    await give(bob, 1);
    await endIn('-31 days');
    expect(await notice(bob)).toBeNull();
  });
});

describe('サーバーの設定', () => {
  it('Plusのないサーバーでは、前にもらった人も、みんなと同じ広さになる', async () => {
    await give(alice, 1);
    const api = startApi({}, { FILES_DIR: '/tmp/unused', STORAGE_GB_WITH_PLUS: undefined });
    expect(await limitOf(alice, api)).toBe(GB);
    expect((await ok(call<PublicConfig>(null, 'GET', '/config'))).plus).toEqual({
      yen: 680,
      gb: 30,
      freeGb: 1,
      historyDays: 365,
      freeHistoryDays: 30,
      recordings: { mb: 2048, freeMb: 200 },
    });
    const without = await ok(call<PublicConfig>(null, 'GET', '/config', undefined, api));
    expect(without.plus).toBeNull();
  });

  it('録音を預かるサーバーだけが、録音の大きさを説明する', async () => {
    const benefits = async (api?: ReturnType<typeof startApi>) => {
      const { plus } = await ok(call<PublicConfig>(null, 'GET', '/config', undefined, api));
      return plusBenefits(plus as PlusOffer);
    };
    const all = await benefits();
    expect(all).toEqual([
      '画像や録音を合計30GBまで保存できます（無料プランは1GB）',
      '自分のプロジェクトのノートの履歴が1年間残ります（無料プランは30日間）',
      '1件2GBまでの録音や動画から議事録を作成できます（無料プランは200MB）',
    ]);
    // 置き場のないサーバー。
    expect(await benefits(startApi({}))).toEqual(all.slice(0, 2));
  });

  it('運営する人に、Plusの終わりが見える', async () => {
    const { plus } = await give(bob, 1);
    const people = await ok(
      manage<PersonUsage[]>('POST', '/people/find', { view: 'ai', query: 'bob' }),
    );
    expect(people).toMatchObject([{ displayName: 'bob', plus: { endsAt: plus.endsAt } }]);
  });
});
