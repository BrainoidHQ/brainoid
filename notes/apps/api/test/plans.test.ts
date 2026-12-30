import type {
  AccountPlan,
  Coupon,
  CouponPreview,
  CreateCoupon,
  CreatedCoupon,
  Me,
  ProjectSummary,
  UsedCoupon,
} from '@brainoid/contract';
import { describe, expect, it } from 'vitest';
import {
  alice,
  bob,
  call,
  carol,
  createBlankProject,
  database,
  expectError,
  ok,
  type Person,
  useApi,
} from './setup.ts';

useApi();

async function create(change: Partial<CreateCoupon> = {}): Promise<CreatedCoupon> {
  await ok(call(alice, 'POST', '/session'));
  const input = { memo: 'ボブさん', months: 3, people: 1, ...change };
  return ok(call<CreatedCoupon>(alice, 'POST', '/admin/coupons', input));
}
const list = () => ok(call<Coupon[]>(alice, 'GET', '/admin/coupons'));
const apply = (who: Person, { token }: { token: string }) =>
  call<UsedCoupon>(who, 'POST', '/coupons/apply', { token });
const planOf = (who: Person) => ok(call<AccountPlan>(who, 'GET', '/account/plan'));

/** いまから何か月か後の日時。月の日数の違いは、データベースに任せる。 */
async function monthsLater(months: number): Promise<number> {
  const { rows } = await database.pool.query<{ at: Date }>(
    'select now() + make_interval(months => $1) as at',
    [months],
  );
  return rows[0]?.at.getTime() ?? 0;
}
async function expectEnd(endsAt: string | null | undefined, months: number) {
  expect(Math.abs(Date.parse(endsAt ?? '') - (await monthsLater(months)))).toBeLessThan(60_000);
}

describe('クーポンを渡す', () => {
  it('招待のない人が登録でき、自分のプロジェクトを作って、AIプランを使える', async () => {
    const coupon = await create();
    expect(coupon.token).toMatch(/^[\w-]{43}$/);
    await expectError(call(bob, 'POST', '/session'), 403, 'invite_required');

    const preview = await ok(
      call<CouponPreview>(null, 'POST', '/coupons/preview', { token: coupon.token }),
    );
    expect(preview).toEqual({ months: 3, expiresAt: coupon.expiresAt });
    await expectEnd((await ok(apply(bob, coupon))).endsAt, 3);

    expect((await ok(call<Me>(bob, 'POST', '/session'))).isAdmin).toBe(false);
    const project = await ok(
      call<ProjectSummary>(bob, 'POST', '/projects', { name: 'ボブのノート' }),
    );
    expect(project.role).toBe('owner');
    const plan = await planOf(bob);
    expect(plan).toMatchObject({ plan: 'ai', used: 0 });
    await expectEnd(plan.endsAt, 3);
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

  it('1人分のクーポンを同時に使っても、1人しか使えない', async () => {
    const coupon = await create();
    const results = await Promise.all([apply(bob, coupon), apply(carol, coupon)]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 410]);
  });

  it('続けて使うと、いまの終わりから延びる。期限なしの人は、もう使わない', async () => {
    await ok(apply(bob, await create({ months: 1 })));
    await expectEnd((await ok(apply(bob, await create({ months: 6 })))).endsAt, 7);
    expect((await ok(apply(bob, await create({ months: null })))).endsAt).toBeNull();
    expect(await planOf(bob)).toMatchObject({ plan: 'ai', endsAt: null });
    const spare = await create();
    await expectError(apply(bob, spare), 400, 'bad_request');
    await ok(apply(carol, spare));
  });

  it('期限が過ぎたもの、取り消したもの、でたらめなものは使えない', async () => {
    const late = await create();
    await database.pool.query("update coupons set expires_at = now() - interval '1 second'");
    const revoked = await create({ people: 2 });
    await ok(apply(bob, revoked));
    await ok(call(alice, 'DELETE', `/admin/coupons/${revoked.id}`));
    await expectError(call(alice, 'DELETE', `/admin/coupons/${revoked.id}`), 404, 'not_found');
    for (const token of [late.token, revoked.token, 'a'.repeat(43)]) {
      await expectError(call(null, 'POST', '/coupons/preview', { token }), 410, 'coupon_invalid');
      await expectError(apply(carol, { token }), 410, 'coupon_invalid');
    }
    // もう使った人は、そのまま続く。
    expect((await planOf(bob)).plan).toBe('ai');
  });
});

describe('退会との関わり', () => {
  it('退会するとプランも消える。使った人数は戻らず、同じクーポンでは入り直せない', async () => {
    const coupon = await create();
    await ok(apply(bob, coupon));
    await ok(call(bob, 'DELETE', '/account'));
    expect((await database.pool.query('select 1 from plan_grants')).rows).toEqual([]);
    expect(await list()).toMatchObject([{ useCount: 1, usedBy: [] }]);
    await expectError(apply(bob, coupon), 410, 'coupon_invalid');
    await expectError(call(bob, 'POST', '/session'), 403, 'invite_required');
  });

  it('運営する人が退会しても、渡したクーポンは使える', async () => {
    const coupon = await create();
    await ok(call(alice, 'DELETE', '/account'));
    await ok(apply(bob, coupon));
    expect((await planOf(bob)).plan).toBe('ai');
  });
});

describe('クーポンを作れる人', () => {
  it('運営する人だけが、作り、見て、取り消せる', async () => {
    const coupon = await create();
    await ok(apply(bob, coupon));
    const input = { memo: '', months: 1, people: 1 };
    for (const [who, status, code] of [
      [bob, 403, 'forbidden'],
      [null, 401, 'unauthenticated'],
    ] as const) {
      await expectError(call(who, 'POST', '/admin/coupons', input), status, code);
      await expectError(call(who, 'GET', '/admin/coupons'), status, code);
      await expectError(call(who, 'DELETE', `/admin/coupons/${coupon.id}`), status, code);
    }
    expect((await ok(call<Me>(alice, 'POST', '/session'))).isAdmin).toBe(true);
    expect(await list()).toHaveLength(1);
  });

  it('おかしな期間や人数では作れない', async () => {
    await ok(call(alice, 'POST', '/session'));
    for (const change of [{ months: 2 }, { people: 0 }, { people: 101 }, { people: 1.5 }]) {
      const input = { memo: '', months: 1, people: 1, ...change };
      await expectError(call(alice, 'POST', '/admin/coupons', input), 400, 'bad_request');
    }
  });
});

describe('プランと、使えるAIの量', () => {
  /** 上限は、試験では、無料プランが5ドル、AIプランが20ドル。 */
  const spend = (payerId: string, dollars: number) =>
    database.pool.query(
      `insert into agent_runs (id, project_id, question, status, cost, payer_id)
       select gen_random_uuid(), id, '聞く', 'done', $2, $1 from projects limit 1`,
      [payerId, dollars * 1_000_000],
    );

  it('AIプランの期限が切れると、無料プランに戻る。書いたものは残り、書き続けられる', async () => {
    await ok(apply(bob, await create()));
    const { id } = await ok(call<Me>(bob, 'POST', '/session'));
    const { slug } = await createBlankProject(bob, 'ボブのノート');
    const root = `/projects/${slug}`;
    const ask = () => call(bob, 'POST', `${root}/chats`, { question: 'まとめて' });
    await spend(id, 6);
    expect((await planOf(bob)).used).toBeCloseTo(0.3);
    await ok(ask());

    await database.pool.query("update plan_grants set ends_at = now() - interval '1 second'");
    expect(await planOf(bob)).toMatchObject({ plan: 'free', endsAt: null, used: 1 });
    const refused = await ask();
    expect(refused).toMatchObject({ status: 429, body: { error: { code: 'ai_limit' } } });
    expect(JSON.stringify(refused.body)).toContain('無料プランで今月使えるAIの分');
    await ok(call(bob, 'POST', `${root}/notes`, { title: '続き', kind: 'note' }));
  });

  it('残りが1回の上限より少なければ、残りの分までしか使わせない', async () => {
    const { id } = await ok(call<Me>(alice, 'POST', '/session'));
    const { slug } = await createBlankProject(alice, '残りわずか');
    const ask = () => call(alice, 'POST', `/projects/${slug}/chats`, { question: 'まとめて' });
    // 1回の上限は0.3ドル。
    await spend(id, 4.8);
    await ok(ask());
    const { rows } = await database.pool.query(
      "select cost::int from agent_runs where purpose = 'chat'",
    );
    expect(rows).toEqual([{ cost: 200_000 }]);
    // いま書いている分で、残りはもうない。
    await expectError(ask(), 429, 'ai_busy');

    // 答えを書くには足りないほど少なければ、使い切ったのと同じ。
    await database.pool.query("update agent_runs set cost = 150_000 where purpose = 'chat'");
    await database.pool.query("update agent_runs set status = 'done'");
    await expectError(ask(), 429, 'ai_limit');
  });

  it('全員で使える分の残りが少なければ、その残りの分までしか使わせない', async () => {
    await ok(apply(bob, await create()));
    const { id } = await ok(call<Me>(bob, 'POST', '/session'));
    const { slug } = await createBlankProject(alice, 'みんなの残り');
    const ask = () => call(alice, 'POST', `/projects/${slug}/chats`, { question: 'まとめて' });
    // 全体で使える分は、50ドル。
    await spend(id, 49.9);
    await ok(ask());
    const { rows } = await database.pool.query(
      "select cost::int from agent_runs where purpose = 'chat'",
    );
    expect(rows).toEqual([{ cost: 100_000 }]);
  });

  it('使い切っても、ほかの人は使える', async () => {
    await ok(apply(bob, await create({ people: 2 })));
    const { slug } = await createBlankProject(alice, 'みんなのノート');
    const root = `/projects/${slug}`;
    const { token } = await ok(call<{ token: string }>(alice, 'POST', `${root}/invites`));
    await ok(call(bob, 'POST', '/invites/accept', { token }));
    await spend((await ok(call<Me>(alice, 'POST', '/session'))).id, 5);
    const ask = (who: Person) => call(who, 'POST', `${root}/chats`, { question: 'まとめて' });
    await expectError(ask(alice), 429, 'ai_limit');
    await ok(ask(bob));
  });

  it('無料プランの人の全員で使える分がなくなっても、AIプランの人は使える', async () => {
    await ok(apply(bob, await create()));
    const { slug } = await createBlankProject(alice, 'みんなのノート');
    const root = `/projects/${slug}`;
    const { token } = await ok(call<{ token: string }>(alice, 'POST', `${root}/invites`));
    for (const who of [bob, carol]) await ok(call(who, 'POST', '/invites/accept', { token }));
    // 無料プランの人の全員で使える分は、20ドル。
    await spend((await ok(call<Me>(carol, 'POST', '/session'))).id, 20);
    const ask = (who: Person) => call(who, 'POST', `${root}/chats`, { question: 'まとめて' });
    const refused = await ask(alice);
    expect(refused).toMatchObject({ status: 429, body: { error: { code: 'ai_limit' } } });
    expect(JSON.stringify(refused.body)).toContain('全員の分を合わせて');
    await ok(ask(bob));
  });

  it('1人が、いくつものプロジェクトで同時に頼んで、ほかの人を待たせることはできない', async () => {
    await ok(call(alice, 'POST', '/session'));
    const ask = async (name: string) => {
      const { slug } = await createBlankProject(alice, name);
      return call(alice, 'POST', `/projects/${slug}/chats`, { question: 'まとめて' });
    };
    for (let n = 1; n <= 5; n++) await ok(ask(`${n}つ目`));
    await expectError(ask('6つ目'), 429, 'ai_busy');
  });
});
