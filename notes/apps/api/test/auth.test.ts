import type { CreatedInvite, Me, ProjectSummary, PublicConfig } from '@brainoid/contract';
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
  startApi,
  useApi,
  viaGitHub,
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

  it('名前と写真は、最初にログインしたときのものを使い、そのあとは本人が直せる', async () => {
    const picture = 'https://example.com/alice.png';
    const open = async (claims: Record<string, unknown>) =>
      (await callWithToken(await signToken(alice, claims))).body;
    const save = async (displayName: string, usesPhoto: boolean) => {
      const response = await rawRequest('/api/account/profile', {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${await signToken(alice, { picture })}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ displayName, usesPhoto }),
      });
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await open({ picture })).toMatchObject({ displayName: 'alice', photoUrl: picture });
    expect(await save('  アリス ', false)).toMatchObject({ displayName: 'アリス', photoUrl: null });
    // ログインし直しても、招待を受け直しても、本人が決めたものは変わらない。
    expect(await open({ picture, name: 'Alice L.' })).toMatchObject({
      displayName: 'アリス',
      photoUrl: null,
    });
    const { slug } = await ok(call<ProjectSummary>(alice, 'POST', '/projects', { name: 'Notes' }));
    const { token } = await ok(call<CreatedInvite>(alice, 'POST', `/projects/${slug}/invites`, {}));
    await ok(call(alice, 'POST', '/invites/accept', { token }));
    expect(await open({ picture })).toMatchObject({ displayName: 'アリス', photoUrl: null });
    expect(await save('アリス', true)).toMatchObject({ displayName: 'アリス', photoUrl: picture });
  });

  it.each([
    ['空白だけ', '  '],
    ['長すぎる', 'あ'.repeat(51)],
    ['記号だけ', '...'],
    ['並びを逆にする文字', 'alice\u202E'],
    ['改行', 'a\nb'],
    ['AIの名前', 'ＡＩ'],
    ['退会した人の名前', '退会した人'],
    ['仮の名前', '名前のない人'],
  ])('使えない名前は断る（%s）', async (_, displayName) => {
    await ok(call(alice, 'POST', '/session'));
    const body = { displayName, usesPhoto: true };
    await expectError(call(alice, 'PUT', '/account/profile', body), 400, 'bad_request');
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
    for (const email_verified of [false, undefined, 'true']) {
      const token = await signToken(alice, { email_verified });
      expect(await callWithToken(token)).toMatchObject({
        status: 403,
        body: { error: { code: 'invite_required' } },
      });
    }
  });

  it('設定にないサービスでログインした人は、受け付けない', async () => {
    // 利用者の一覧を共用する、ほかの製品のログインの方法。
    for (const firebase of [
      { sign_in_provider: 'facebook.com' },
      { sign_in_provider: 'password' },
      { sign_in_provider: 'anonymous' },
      {},
      undefined,
    ]) {
      expect(await callWithToken(await signToken(alice, { firebase }))).toMatchObject({
        status: 403,
        body: { error: { code: 'provider_unavailable' } },
      });
    }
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
      body: { error: { code: 'forbidden' } },
    });
  });
});

describe('Google以外でのログイン', () => {
  const octo = viaGitHub(alice);

  async function invite(): Promise<string> {
    await ok(call(alice, 'POST', '/session'));
    const { slug } = await ok(call<ProjectSummary>(alice, 'POST', '/projects', { name: 'Notes' }));
    const { token } = await ok(call<CreatedInvite>(alice, 'POST', `/projects/${slug}/invites`));
    return token;
  }

  it('招待があれば登録できる。確かめられていないメールアドレスは、どこにも残さない', async () => {
    const token = await invite();
    await expectError(call(octo, 'POST', '/session'), 403, 'invite_required');
    await ok(call(octo, 'POST', '/invites/accept', { token }));
    const me = await ok(call<Me>(octo, 'POST', '/session'));
    expect(me).toMatchObject({ email: null, displayName: 'alice', isAdmin: false });
    // 同じメールアドレスの人とは、別の人のまま。
    expect(me.id).not.toBe((await ok(call<Me>(alice, 'POST', '/session'))).id);
    const { rows } = await database.pool.query('select email from users order by email');
    expect(rows).toEqual([{ email: alice.email }, { email: null }]);
  });

  it('運営する人と同じメールアドレスでも、運営する人にはならない', async () => {
    await ok(call(octo, 'POST', '/invites/accept', { token: await invite() }));
    await expectError(call(octo, 'GET', '/admin/coupons'), 403, 'forbidden');
  });

  it('あとからメールアドレスが確かめられたら、同じ人のまま取り込む', async () => {
    await ok(call(octo, 'POST', '/invites/accept', { token: await invite() }));
    const { id } = await ok(call<Me>(octo, 'POST', '/session'));
    // Googleを足した人。GitHubでログインしても、確かめられたメールアドレスが付いてくる。
    const verified = await signToken(octo, { email: bob.email, email_verified: true });
    expect(await callWithToken(verified)).toMatchObject({
      status: 200,
      body: { id, email: bob.email },
    });
  });

  it('名前もメールアドレスもなくても使える', async () => {
    const token = await signToken(octo, { name: undefined, email: undefined });
    const accepted = await rawRequest('/api/invites/accept', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: await invite() }),
    });
    expect(accepted.status).toBe(200);
    expect(await callWithToken(token)).toMatchObject({
      status: 200,
      body: { email: null, displayName: '名前のない人' },
    });
    // GitHubのユーザー名は、登録の直後にわかることがある。
    expect((await callWithToken(await signToken(octo))).body).toMatchObject({
      displayName: octo.name,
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

  it('ログインに使えるサービスは、何も書かなければGoogleだけ。知らない名前では起動しない', () => {
    const read = (value?: string) =>
      parseServerEnv({ ...base, SIGN_IN_PROVIDERS: value }).SIGN_IN_PROVIDERS;
    expect(read()).toEqual(['google']);
    expect(read('')).toEqual(['google']);
    expect(read(' github, google ')).toEqual(['google', 'github']);
    expect(read('github')).toEqual(['github']);
    expect(() => read('google,twitter')).toThrow();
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

  it('招待がないと登録できないかを、ログインする前に伝える', async () => {
    const isInviteOnly = async (env: Parameters<typeof startApi>[1]) => {
      const response = await startApi({}, env).request('/api/config');
      return ((await response.json()) as PublicConfig).inviteOnly;
    };
    expect(await isInviteOnly({})).toBe(true);
    expect(await isInviteOnly({ SIGNUP_MODE: 'open' })).toBe(false);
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
