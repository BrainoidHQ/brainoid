import type { CreatedCoupon } from '@brainoid/account-contract';
import { termsOf } from '@brainoid/account-core';
import type { CreatedInvite, ProjectSummary } from '@brainoid/notes-contract';
import type { Me, Terms } from '@brainoid/shared-contract';
import { beforeEach, describe, expect, it } from 'vitest';
import type { createApp } from '../../../app/src/parts/site.ts';
import {
  alice,
  bob,
  call as callPlain,
  database,
  expectError,
  manage,
  ok,
  type Person,
  type Reply,
  signToken,
  startApi,
  useApi,
} from '../../../app/test/setup.ts';

useApi();

const FIRST = '2026-01-15';
const SECOND = '2026-06-01';
const LATER = '2999-01-01';
const termsAt = (version: string): Terms => ({
  version,
  url: `https://example.com/terms/${version}`,
  privacyUrl: `https://example.com/privacy/${version}`,
  points: ['18歳以上の人だけが使えます'],
  changes: `${version}に変わること`,
});
const start = (...versions: string[]) => startApi({}, { TERMS: versions.map(termsAt) });

let app: ReturnType<typeof createApp>;
beforeEach(() => {
  app = start(FIRST);
});

async function call<T>(who: Person, path: string, body?: unknown, signedInAgo = 10) {
  const authTime = Math.floor(Date.now() / 1000) - signedInAgo;
  const response = await app.request(`/api${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${await signToken(who, { auth_time: authTime })}`,
      'Content-Type': 'application/json',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() } as Reply<T>;
}
const agree = (who: Person, version: string, signedInAgo?: number) =>
  call<Me>(who, '/session/agree', { version }, signedInAgo);
const open = (who: Person) => call<Me>(who, '/session');

const agreed = async () => {
  const { rows } = await database.pool.query(
    `select u.email, a.version::text, a.agreed_at from agreements a join users u on u.id = a.user_id
     order by a.version, u.email`,
  );
  return rows.map(({ email, version }) => [email, version]);
};
const people = async () =>
  (await database.pool.query('select count(*)::int as count from users')).rows[0].count;

describe('規約への同意', () => {
  it('同意するまで、何も登録しない。同意すると、いつ、どの版に同意したかが残る', async () => {
    await expectError(open(alice), 403, 'terms_required');
    expect(await people()).toBe(0);
    // 規約を読んでいる間に、ログインから時間がたっていてもよい。
    await ok(agree(alice, FIRST, 3_600));
    expect(await agreed()).toEqual([[alice.email, FIRST]]);
    await ok(open(alice));
    await ok(agree(alice, FIRST));
    expect(await agreed()).toHaveLength(1);
  });

  it('開いただけでは、時間のたったログインで登録しない', async () => {
    await expectError(call(alice, '/session', undefined, 3_600), 403, 'stale_sign_in');
    // 前の版に同意しても、登録しない。
    await expectError(agree(alice, '2026-01-01', 3_600), 403, 'stale_sign_in');
    expect(await people()).toBe(0);
  });

  it('版が変わると、もう一度尋ねる。同意しなくても、書き出しと退会はできる。前の記録も残る', async () => {
    expect(await ok(agree(alice, FIRST))).toMatchObject({ mustAgree: false });
    app = start(FIRST, SECOND);
    expect(await ok(open(alice))).toMatchObject({ email: alice.email, mustAgree: true });
    expect(await agreed()).toEqual([[alice.email, FIRST]]);
    await ok(callPlain(alice, 'GET', '/account/withdrawal'));
    await expectError(agree(alice, FIRST), 403, 'terms_required');
    expect(await ok(agree(alice, SECOND))).toMatchObject({ mustAgree: false });
    expect(await ok(open(alice))).toMatchObject({ mustAgree: false });
    expect(await agreed()).toEqual([
      [alice.email, FIRST],
      [alice.email, SECOND],
    ]);
  });

  it('招待やクーポンで登録するときも、同意が要る。使ったことにはならない', async () => {
    await ok(agree(alice, FIRST));
    const { slug } = await ok(
      callPlain<ProjectSummary>(alice, 'POST', '/projects', { name: 'Team' }),
    );
    const invite = await ok(callPlain<CreatedInvite>(alice, 'POST', `/projects/${slug}/invites`));
    const coupon = await ok(
      manage<CreatedCoupon>('POST', '/coupons', { memo: '友達', yen: 500, months: 0, people: 1 }),
    );
    for (const [path, token] of [
      ['/invites/accept', invite.token],
      ['/account/coupons/apply', coupon.token],
    ] as const) {
      await expectError(call(bob, path, { token }), 403, 'terms_required');
      await expectError(
        call(bob, path, { token, agreedTerms: '2026-01-01' }),
        403,
        'terms_required',
      );
      expect(await people()).toBe(1);
      await ok(call(bob, path, { token, agreedTerms: FIRST }));
      expect(await agreed()).toEqual([
        [alice.email, FIRST],
        [bob.email, FIRST],
      ]);
      await ok(open(bob));
      await ok(callPlain(bob, 'DELETE', '/account'));
      // 退会すると、同意の記録も消える。
      expect(await agreed()).toHaveLength(1);
    }
  });

  it('文書の場所は、ログインする前にもわかる。決めていないサーバーでは、何も尋ねない', async () => {
    const response = await app.request('/api/config');
    expect(await response.json()).toMatchObject({ terms: termsAt(FIRST), nextTerms: null });

    app = startApi({});
    expect(await (await app.request('/api/config')).json()).toMatchObject({
      terms: null,
      nextTerms: null,
    });
    await expectError(agree(alice, FIRST, 3_600), 403, 'stale_sign_in');
    await ok(open(alice));
    await ok(agree(alice, FIRST));
    expect(await agreed()).toEqual([]);
  });

  it('次の版は、前もって知らせ、効力が生じる日になると、いまの版になる', async () => {
    app = start(FIRST, LATER);
    const config = await (await app.request('/api/config')).json();
    expect(config).toMatchObject({ terms: termsAt(FIRST), nextTerms: termsAt(LATER) });
    // 知らせているだけで、まだ同意は求めない。
    expect(await ok(agree(alice, FIRST))).toMatchObject({ mustAgree: false });
    await expectError(agree(alice, LATER), 403, 'terms_required');

    const versionsAt = (now: string, ...versions: string[]) => {
      const { current, next } = termsOf({ TERMS: versions.map(termsAt) }, new Date(now));
      return [current?.version, next?.version];
    };
    // 日付は、日本の時刻で変わる。
    expect(versionsAt('2026-05-31T14:59:59Z', FIRST, SECOND, LATER)).toEqual([FIRST, SECOND]);
    expect(versionsAt('2026-05-31T15:00:00Z', FIRST, SECOND, LATER)).toEqual([SECOND, LATER]);
    expect(versionsAt('2999-01-01T00:00:00Z', FIRST, SECOND, LATER)).toEqual([LATER, undefined]);
    // 最初の版は、始まる日より前に登録する人にも尋ねる。
    expect(versionsAt('2025-12-31T00:00:00Z', FIRST, SECOND)).toEqual([FIRST, SECOND]);
  });
});
