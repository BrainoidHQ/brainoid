import type { CreatedInvite, Me, ProjectSummary } from '@brainoid/contract';
import { describe, expect, it } from 'vitest';
import { parseServerEnv, parseSyncEnv } from '../src/env.ts';
import {
  alice,
  bob,
  call,
  callWithToken,
  carol,
  database,
  expectError,
  ok,
  otherKey,
  PROJECT_ID,
  rawRequest,
  signToken,
  useApi,
} from './setup.ts';

useApi();
const now = () => Math.floor(Date.now() / 1000);

describe('ログイン', () => {
  it('許可リストの人は登録される。大文字と小文字は区別しない', async () => {
    const me = await ok(call<Me>(alice, 'POST', '/session'));
    expect(me).toMatchObject({ email: 'alice@example.com', displayName: 'alice', photoUrl: null });
    expect(await ok(call<Me>(alice, 'POST', '/session'))).toEqual(me);
  });

  it('招待のない人は登録されない', async () => {
    await expectError(call(bob, 'POST', '/session'), 403, 'invite_required');
    await expectError(call(bob, 'GET', '/projects'), 403, 'invite_required');
    const { rows } = await database.pool.query('select 1 from users');
    expect(rows).toHaveLength(0);
  });

  it('Google側で名前が変わったら取り込む', async () => {
    const before = await ok(call<Me>(alice, 'POST', '/session'));
    const after = await ok(call<Me>({ ...alice, name: 'アリス' }, 'POST', '/session'));
    expect(after).toEqual({ ...before, displayName: 'アリス' });
  });

  it('同時に何度来ても、登録は1人分だけ', async () => {
    await Promise.all(Array.from({ length: 5 }, () => ok(call(alice, 'POST', '/session'))));
    const { rows } = await database.pool.query('select 1 from users');
    expect(rows).toHaveLength(1);
  });

  it('停止された人は使えない', async () => {
    await ok(call(alice, 'POST', '/session'));
    await database.pool.query('update users set disabled_at = now()');
    await expectError(call(alice, 'POST', '/session'), 403, 'account_disabled');
    await expectError(call(alice, 'GET', '/projects'), 403, 'account_disabled');
  });
});

describe('トークンの検査', () => {
  it.each([
    ['期限切れ', { exp: now() - 60 }],
    ['別のサービス宛て', { aud: 'other-project' }],
    ['別の発行元', { iss: 'https://securetoken.google.com/other-project' }],
    ['利用者番号なし', { sub: '' }],
  ])('%sは受け付けない', async (_name, claims) => {
    expect(await callWithToken(await signToken(alice, claims))).toMatchObject({
      status: 401,
      body: { error: { code: 'unauthenticated' } },
    });
  });

  it('別の鍵で署名されたもの、署名のないもの、壊れたものは受け付けない', async () => {
    const payload = Buffer.from(
      JSON.stringify({
        sub: alice.uid,
        email: alice.email,
        email_verified: true,
        iss: `https://securetoken.google.com/${PROJECT_ID}`,
        aud: PROJECT_ID,
        iat: now(),
        exp: now() + 3600,
      }),
    ).toString('base64url');
    const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${payload}.`;
    for (const token of [await signToken(alice, {}, otherKey), unsigned, 'broken']) {
      expect((await callWithToken(token)).status).toBe(401);
    }
  });

  it('メールアドレスが未確認なら、許可リストにあっても入れない', async () => {
    const token = await signToken(alice, { email_verified: false });
    expect(await callWithToken(token)).toMatchObject({
      status: 403,
      body: { error: { code: 'email_unverified' } },
    });
  });

  it('ログインしていなければ401', async () => {
    await expectError(call(null, 'GET', '/projects'), 401, 'unauthenticated');
  });
});

describe('運営する人だけの道', () => {
  it('どの道でも、あるかどうかを答える前に、運営する人かを確かめる', async () => {
    await ok(call(alice, 'POST', '/session'));
    const { slug } = await ok(call<ProjectSummary>(alice, 'POST', '/projects', { name: 'Notes' }));
    const { token } = await ok(call<CreatedInvite>(alice, 'POST', `/projects/${slug}/invites`));
    await ok(call(bob, 'POST', '/invites/accept', { token }));
    // 最後の1つは、まだない道。確かめるのを忘れたまま足すことがないように、ここも守られている。
    for (const path of ['/admin', '/admin/coupons', '/admin/publications/stops', '/admin/new']) {
      await expectError(call(null, 'GET', path), 401, 'unauthenticated');
      await expectError(call(carol, 'GET', path), 403, 'invite_required');
      await expectError(call(bob, 'GET', path), 403, 'forbidden');
    }
    await ok(call(alice, 'GET', '/admin/coupons'));
    await expectError(call(alice, 'GET', '/admin/new'), 404, 'not_found');
  });

  it('メールアドレスが未確認なら、運営する人のアドレスでも入れない', async () => {
    await ok(call(alice, 'POST', '/session'));
    const token = await signToken(alice, { email_verified: false });
    expect(await callWithToken(token, '/admin/coupons', 'GET')).toMatchObject({
      status: 403,
      body: { error: { code: 'email_unverified' } },
    });
  });
});

describe('設定と入口', () => {
  const base = {
    AUTH_PROJECT_ID: 'p',
    AUTH_API_KEY: 'k',
    AUTH_DOMAIN: 'd',
    SYNC_URL: 'wss://example.com/sync',
  };

  it('本番では、署名を確かめないエミュレーターを使えない', () => {
    const emulator = { ...base, AUTH_EMULATOR_URL: 'http://127.0.0.1:9099' };
    const production = { ...emulator, NODE_ENV: 'production' };
    expect(() => parseServerEnv(production)).toThrow('AUTH_EMULATOR_URL');
    expect(() => parseSyncEnv(production)).toThrow('AUTH_EMULATOR_URL');
    expect(
      parseServerEnv({ ...emulator, NODE_ENV: 'development' }).AUTH_EMULATOR_URL,
    ).toBeDefined();
  });

  it('規約の版は、古い順に、変わったことを添えて書く', () => {
    const read = (value: unknown) =>
      parseServerEnv({ ...base, TERMS: typeof value === 'string' ? value : JSON.stringify(value) })
        .TERMS;
    const terms = {
      version: '2027-01-15',
      url: 'https://example.com/terms',
      privacyUrl: 'https://example.com/privacy',
    };
    const next = { ...terms, version: '2027-06-01', changes: '料金を変えます' };
    expect(parseServerEnv(base).TERMS).toEqual([]);
    expect(read('')).toEqual([]);
    expect(read([{ ...terms, points: ['18歳以上の人だけが使えます'] }, next])).toEqual([
      { ...terms, points: ['18歳以上の人だけが使えます'], changes: null },
      { ...next, points: [] },
    ]);
    expect(() => read('2027-01-15')).toThrow('JSON');
    expect(() => read([next, terms])).toThrow('古い順');
    expect(() => read([terms, terms])).toThrow('古い順');
    expect(() => read([terms, { ...next, changes: null }])).toThrow('changes');
    expect(() => read([{ ...terms, version: '第2版' }])).toThrow();
    expect(() => read([{ ...terms, privacyUrl: '' }])).toThrow();
  });

  it('大きすぎる本文、壊れたJSON、ないAPIを、決まった形のエラーで返す', async () => {
    const post = (body: string) =>
      rawRequest('/api/invites/preview', {
        method: 'POST',
        body,
        headers: { 'Content-Type': 'application/json', 'Content-Length': String(body.length) },
      });
    expect((await post(`{"token":"${'a'.repeat(70_000)}"}`)).status).toBe(413);
    expect((await post('{')).status).toBe(400);
    const missing = await rawRequest('/api/nothing');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('Cache-Control')).toBe('no-store');
    expect(await missing.json()).toMatchObject({ error: { code: 'not_found' } });
  });

  it('データベースにつながるかを答える', async () => {
    expect((await rawRequest('/api/ready')).status).toBe(200);
  });
});
