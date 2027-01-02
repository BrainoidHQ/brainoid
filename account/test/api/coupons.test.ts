import type {
  Coupon,
  CouponPreview,
  CreateCoupon,
  CreatedCoupon,
  UsedCoupon,
} from '@brainoid/account-contract';
import { createToken, hashToken } from '@brainoid/account-core';
import type { ProjectSummary } from '@brainoid/notes-contract';
import { describe, expect, it } from 'vitest';
import {
  alice,
  balanceOf,
  bob,
  call,
  carol,
  createBlankProject,
  database,
  expectError,
  manage,
  ok,
  type Person,
  startAdmin,
  useApi,
} from '../../../app/test/setup.ts';

useApi();

/** 登録したときの、お試し。 */
const TRIAL = 1_250;

async function create(change: Partial<CreateCoupon> = {}): Promise<CreatedCoupon> {
  await ok(call(alice, 'POST', '/session'));
  const input = { memo: 'ボブさん', yen: 1_000, months: 0, people: 1, ...change };
  return ok(manage<CreatedCoupon>('POST', '/coupons', input));
}
const list = () => ok(manage<Coupon[]>('GET', '/coupons'));
const apply = (who: Person, { token }: { token: string }) =>
  call<UsedCoupon>(who, 'POST', '/account/coupons/apply', { token });

describe('クーポンを渡す', () => {
  it('招待のない人が登録でき、自分のプロジェクトを作って、もらった残高を使える', async () => {
    const coupon = await create();
    expect(coupon.token).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){3}[0-9A-HJKMNP-TV-Z]{4}$/);
    await expectError(call(bob, 'POST', '/session'), 403, 'invite_required');

    const preview = await ok(
      call<CouponPreview>(null, 'POST', '/account/coupons/preview', { token: coupon.token }),
    );
    expect(preview).toEqual({ yen: 1_000, months: 0, expiresAt: coupon.expiresAt });
    expect(await ok(apply(bob, coupon))).toEqual({
      yen: 1_000,
      months: 0,
      balanceYen: TRIAL + 1_000,
      plus: { isActive: false, endsAt: null, payment: null, hasReceipts: false },
    });

    await ok(call(bob, 'POST', '/session'));
    const project = await ok(
      call<ProjectSummary>(bob, 'POST', '/projects', { name: 'ボブのノート' }),
    );
    expect(project.role).toBe('owner');
    const balance = await balanceOf(bob);
    expect(balance).toMatchObject({ yen: TRIAL + 1_000, bought: 0 });
    // どちらも、半年たつと使えなくなる。
    const { rows } = await database.pool.query("select now() + interval '6 months' as at");
    for (const { expiresAt } of balance.given) {
      expect(Math.abs(Date.parse(expiresAt ?? '') - rows[0].at.getTime())).toBeLessThan(60_000);
    }
    // 渡した人のプロジェクトは、クーポンでは見えない。
    const mine = await createBlankProject(alice, 'Private');
    await expectError(call(bob, 'GET', `/projects/${mine.slug}`), 404, 'not_found');
  });

  it('決めた人数まで使える。同じ人が2度押しても、1回分', async () => {
    const coupon = await create({ people: 2 });
    const first = await ok(apply(bob, coupon));
    expect(await ok(apply(bob, coupon))).toEqual(first);
    await ok(apply(carol, coupon));
    const dave = { uid: 'uid-dave', name: 'dave', email: 'dave@example.com' };
    await expectError(apply(dave, coupon), 410, 'coupon_invalid');
    // 使えなかった人は、登録もされない。
    await expectError(call(dave, 'POST', '/session'), 403, 'invite_required');

    const [listed] = await list();
    expect(listed).toMatchObject({ memo: 'ボブさん', people: 2, useCount: 2, isRevoked: false });
    expect(listed?.usedBy.map(({ displayName }) => displayName)).toEqual(['bob', 'carol']);
    expect(listed).not.toHaveProperty('token');
  });

  it('1人分のクーポンを同時に使っても、1人しか使えない。1人が同時に押しても、1回分', async () => {
    const coupon = await create();
    const results = await Promise.all([apply(bob, coupon), apply(carol, coupon)]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 410]);

    const own = await create({ people: 5 });
    await Promise.all([apply(alice, own), apply(alice, own), apply(alice, own)]);
    expect((await balanceOf(alice)).yen).toBe(TRIAL + 1_000);
    expect((await list())[0]?.useCount).toBe(1);
  });

  it('別のクーポンを続けて使うと、残高が増える', async () => {
    await ok(apply(bob, await create({ yen: 500 })));
    const { balanceYen } = await ok(apply(bob, await create({ yen: 3_000 })));
    expect(balanceYen).toBe(TRIAL + 3_500);
  });

  it('コードは、小文字や全角でも、区切りがなくても、見間違えていても通じる', async () => {
    const { token } = await create({ people: 5 });
    const typed = [
      token.toLowerCase().replaceAll('-', ''),
      ` ${token.replaceAll('-', ' ')}\n`,
      token.replace(/[0-9A-Z]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 0xfee0)),
      token.replaceAll('0', 'O').replaceAll('1', 'l'),
    ];
    for (const token of typed) {
      await ok(call(null, 'POST', '/account/coupons/preview', { token }));
    }
    await ok(apply(bob, { token: typed[0] ?? '' }));
  });

  it('前の版で配ったリンクの、長いトークンも使える', async () => {
    await create();
    const token = createToken();
    await database.pool.query('update account.coupons set token_hash = $1', [hashToken(token)]);
    await ok(apply(bob, { token }));
  });

  it('期限が過ぎたもの、取り消したもの、でたらめなものは使えない', async () => {
    const late = await create();
    await database.pool.query(
      "update account.coupons set expires_at = now() - interval '1 second'",
    );
    const revoked = await create({ people: 2 });
    await ok(apply(bob, revoked));
    await ok(manage('DELETE', `/coupons/${revoked.id}`));
    await expectError(manage('DELETE', `/coupons/${revoked.id}`), 404, 'not_found');
    for (const token of [late.token, revoked.token, 'AAAA-AAAA-AAAA-AAAA', '？']) {
      await expectError(
        call(null, 'POST', '/account/coupons/preview', { token }),
        410,
        'coupon_invalid',
      );
      await expectError(apply(carol, { token }), 410, 'coupon_invalid');
    }
    // もう使った人の残高は、そのまま残る。
    expect((await balanceOf(bob)).yen).toBe(TRIAL + 1_000);
  });
});

describe('退会との関わり', () => {
  it('退会しても使った人数は戻らず、同じ人は、入り直しても同じクーポンを使えない', async () => {
    const coupon = await create({ people: 3 });
    await ok(apply(bob, coupon));
    await ok(call(bob, 'DELETE', '/account'));
    expect(await list()).toMatchObject([{ useCount: 1, usedBy: [] }]);
    await expectError(apply(bob, coupon), 410, 'coupon_invalid');
    await expectError(call(bob, 'POST', '/session'), 403, 'invite_required');
    // 別のクーポンなら入り直せる。お試しは、もう付かない。
    const another = await create();
    expect(await ok(apply(bob, another))).toMatchObject({ yen: 1_000, balanceYen: 1_000 });
  });

  it('運営する人が退会しても、渡したクーポンは使える', async () => {
    const coupon = await create();
    await ok(call(alice, 'DELETE', '/account'));
    await ok(apply(bob, coupon));
  });
});

describe('クーポンを作る', () => {
  it('おかしな額や人数、空のクーポンは作れない。サーバーにないものは渡せない', async () => {
    await ok(call(alice, 'POST', '/session'));
    const input = { memo: '', yen: 500, months: 0, people: 1 };
    const people = [{ people: 0 }, { people: 101 }, { people: 1.5 }];
    for (const change of [{ yen: 501 }, { yen: 0 }, { months: 2 }, ...people]) {
      await expectError(manage('POST', '/coupons', { ...input, ...change }), 400, 'bad_request');
    }
    const api = startAdmin({ AI_YEN_PER_USD: undefined });
    await expectError(manage('POST', '/coupons', input, api), 400, 'bad_request');
    await ok(manage('POST', '/coupons', { ...input, yen: 0, months: 1 }, api));
    const withoutPlus = startAdmin({ STORAGE_GB_WITH_PLUS: undefined });
    await ok(manage('POST', '/coupons', input, withoutPlus));
    await expectError(
      manage('POST', '/coupons', { ...input, months: 1 }, withoutPlus),
      400,
      'bad_request',
    );
  });
});
