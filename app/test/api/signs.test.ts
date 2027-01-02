import { createClientFinder } from '@brainoid/account-core';
import type { ProjectSummary } from '@brainoid/notes-contract';
import { log, sawSign, sawUnreadable } from '@brainoid/shared-server';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { IAP_HEADER } from '../../../admin/api/src/iap.ts';
import { findPicture } from '../../../notes/worker/src/pictures.ts';
import {
  ADMIN_URL,
  alice,
  bob,
  call,
  createBlankProject,
  manage,
  ok,
  passEntrance,
  rawRequest,
  startAdmin,
  URLS,
  useApi,
} from '../setup.ts';

/** 攻撃の兆し。断り方は、それぞれの試験で確かめる。ここでは、数えて、知らせることだけを見る。 */

useApi();

const alarms = vi.spyOn(log, 'error');
const HOUR = 60 * 60 * 1000;

beforeEach(() => alarms.mockClear());

const signs = () => alarms.mock.calls.map(([facts]) => (facts as { sign?: string }).sign);
const times = async (count: number, act: () => unknown) => {
  for (let n = 0; n < count; n++) await act();
};

it('運営する人が使うだけでは、知らせない', async () => {
  await ok(call(alice, 'POST', '/session'));
  await ok(manage('GET', '/config'));
  expect(signs()).toEqual([]);
});

it('断ったところで、数えている', async () => {
  await ok(call(alice, 'POST', '/session'));
  const { slug } = await createBlankProject(alice, '読書会');
  await times(101, () => call<ProjectSummary>(alice, 'GET', `/projects/${slug}-other`));
  expect(alarms.mock.calls.at(-1)?.[0]).toMatchObject({ sign: 'prowling', uid: alice.uid });

  await times(121, () => call(null, 'POST', '/invites/preview', { token: 'x'.repeat(43) }));
  expect(signs().at(-1)).toBe('guessed-link');

  await times(121, () =>
    rawRequest(`${URLS.notes}/api/login`, {
      method: 'DELETE',
      headers: { Origin: 'https://evil.example' },
    }),
  );
  expect(signs().at(-1)).toBe('foreign-page');

  await times(61, () =>
    rawRequest(`${URLS.account}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'broken' }),
    }),
  );
  expect(signs().at(-1)).toBe('forged-login');
});

describe('数え方', () => {
  let now = Date.now();
  let clock: MockInstance;
  beforeEach(() => {
    // 前の試験で数えた分も、知らせた分も、全部戻るまで進める。
    now += 48 * HOUR;
    clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  });
  afterEach(() => clock.mockRestore());

  it('管理画面の入口を通らない接続は、1度で知らせる。続いても、1時間に1度だけ', async () => {
    const around = () => startAdmin().request(`${ADMIN_URL}/`);
    await around();
    expect(alarms.mock.calls).toEqual([
      [{ alarm: 'attack', sign: 'around-entrance' }, expect.stringContaining('入口を通らない')],
    ]);
    await times(5, around);
    expect(signs()).toHaveLength(1);
    now += HOUR;
    await around();
    expect(signs()).toHaveLength(2);
  });

  it('入口を通った、運営する人ではない人も、1度で知らせる。メールアドレスは残さない', async () => {
    const headers = { [IAP_HEADER]: await passEntrance(bob.email) };
    await startAdmin().request(`${ADMIN_URL}/api/config`, { headers });
    expect(signs()).toEqual(['not-operator']);
    expect(JSON.stringify(alarms.mock.calls)).not.toContain(bob.email);
  });

  it('ふだんの数を超えたら知らせる。時間がたてば、数え直す', () => {
    for (let n = 0; n < 20; n++) sawSign('inner-address');
    expect(signs()).toEqual([]);
    now += HOUR;
    for (let n = 0; n < 20; n++) sawSign('inner-address');
    expect(signs()).toEqual([]);
    sawSign('inner-address');
    expect(signs()).toEqual(['inner-address']);
  });

  it('ページや、外部のアプリの説明が、社内のサーバーを指していたら数える', async () => {
    const findClient = createClientFinder(undefined, sawUnreadable);
    const { signal } = new AbortController();
    for (let n = 0; n < 10; n++) {
      expect(await findPicture('https://localhost/1', signal)).toBeNull();
      expect(await findClient(`https://localhost/${n}.json`)).toBeNull();
    }
    sawUnreadable(new Error('ページを開けません'));
    expect(signs()).toEqual([]);
    await findClient('https://localhost/app.json');
    expect(signs()).toEqual(['inner-address']);
  });

  it('1人が探り回るのは、人ごとに数える', () => {
    for (const who of ['uid-alice', 'uid-bob', 'uid-carol']) {
      for (let n = 0; n < 100; n++) sawSign('prowling', who);
    }
    expect(signs()).toEqual([]);
    sawSign('prowling', 'uid-bob');
    expect(alarms.mock.calls[0]?.[0]).toEqual({
      alarm: 'attack',
      sign: 'prowling',
      uid: 'uid-bob',
    });
  });
});
