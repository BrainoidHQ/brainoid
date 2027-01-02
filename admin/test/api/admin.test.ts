import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CreatedCoupon } from '@brainoid/account-contract';
import { createAdminApp, createOperatorVerifier, parseAdminEnv } from '@brainoid/admin-api';
import type { NoteSummary } from '@brainoid/notes-contract';
import type { Me } from '@brainoid/shared-contract';
import { describe, expect, it } from 'vitest';
import {
  ADMIN_URL,
  alice,
  bob,
  call,
  createBlankProject,
  database,
  expectError,
  manage,
  ok,
  otherEntranceKey,
  passEntrance,
  startAdmin,
  URLS,
  useApi,
} from '../../../app/test/setup.ts';
import { IAP_HEADER } from '../../api/src/iap.ts';

/** 管理画面を、だれが使えるか。できることは、people、coupons、publishingの試験で確かめる。 */

useApi();

/** どの道も、答える前に確かめる。最後の1つは、まだない道。確かめるのを忘れたまま足すことがないように。 */
const PATHS: [method: string, path: string][] = [
  ['GET', '/config'],
  ['POST', '/people/find'],
  ['PUT', '/people/00000000-0000-7000-8000-000000000000/stop'],
  ['GET', '/balance/unused'],
  ['GET', '/coupons'],
  ['PUT', '/pauses/service'],
  ['DELETE', '/logins'],
  ['GET', '/notes/publications/stops'],
  ['GET', '/new'],
];

const ask = (assertion: string | null, [method, path] = PATHS[0] as [string, string], more = {}) =>
  startAdmin().request(`${ADMIN_URL}/api${path}`, {
    method,
    headers: { ...(assertion === null ? {} : { [IAP_HEADER]: assertion }), ...more },
  });
async function refusal(response: Response): Promise<[number, string, string]> {
  const { error } = (await response.json()) as { error: { code: string; message: string } };
  return [response.status, error.code, error.message];
}

describe('管理画面を使える人', () => {
  it('入口の証明書がないか、おかしければ、どの道でも断る', async () => {
    await ok(call(alice, 'POST', '/session'));
    const past = Math.floor(Date.now() / 1000) - 60;
    const broken = [
      null,
      'broken',
      await passEntrance(alice.email, {}, otherEntranceKey),
      await passEntrance(alice.email, { aud: '/projects/1/locations/x/services/other' }),
      await passEntrance(alice.email, { iss: 'https://accounts.google.com' }),
      await passEntrance(alice.email, { exp: past }),
      await passEntrance(alice.email, { email: undefined }),
    ];
    for (const assertion of broken) {
      for (const path of PATHS) {
        expect((await refusal(await ask(assertion, path))).slice(0, 2)).toEqual([403, 'forbidden']);
      }
    }
  });

  it('入口を通っても、運営する人でなければ、どの道でも断る', async () => {
    await ok(call(alice, 'POST', '/session'));
    const assertion = await passEntrance(bob.email);
    for (const path of PATHS) {
      expect(await refusal(await ask(assertion, path))).toEqual([
        403,
        'forbidden',
        'bob@example.comは、運営者として登録されていません',
      ]);
    }
  });

  it('まだNotesを使っていないか、利用を止められている人は、運営する人でも使えない', async () => {
    const assertion = await passEntrance(alice.email);
    expect(await refusal(await ask(assertion))).toEqual([
      403,
      'forbidden',
      '先に、alice@example.comでBrainoid Notesに登録してください',
    ]);
    await ok(call(alice, 'POST', '/session'));
    expect((await ask(assertion)).status).toBe(200);
    await database.pool.query('update users set disabled_at = now()');
    expect((await refusal(await ask(assertion))).slice(0, 2)).toEqual([403, 'account_disabled']);
  });

  it('大文字と小文字は区別しない。ない道は、運営する人にだけ、ないと答える', async () => {
    await ok(call(alice, 'POST', '/session'));
    const assertion = await passEntrance('ALICE@Example.com');
    expect(await (await ask(assertion)).json()).toEqual({
      urls: URLS,
      contactEmail: null,
      usesBalance: true,
      plus: { yen: 680, gb: 30, freeGb: 1 },
    });
    await expectError(manage('GET', '/new'), 404, 'not_found');
  });

  it('ほかの画面からは呼べない', async () => {
    await ok(call(alice, 'POST', '/session'));
    const assertion = await passEntrance(alice.email);
    for (const from of [
      { Origin: URLS.notes },
      { Origin: 'https://evil.example' },
      { 'Sec-Fetch-Site': 'same-site' },
      { 'Sec-Fetch-Site': 'cross-site' },
    ]) {
      for (const path of PATHS) {
        const [status, code] = await refusal(await ask(assertion, path, from));
        expect([status, code]).toEqual([403, 'forbidden']);
      }
    }
    const own = { Origin: ADMIN_URL, 'Sec-Fetch-Site': 'same-origin' };
    expect((await ask(assertion, PATHS[0], own)).status).toBe(200);
  });

  it('入口の公開鍵を取れないときは、断らずに、こちらの失敗だと伝える', async () => {
    const app = createAdminApp({
      db: database.db,
      env: parseAdminEnv({ NODE_ENV: 'test' }),
      verify: createOperatorVerifier({
        audience: '/projects/1/locations/x/services/y',
        keys: async () => {
          throw new TypeError('fetch failed');
        },
      }),
    });
    const headers = { [IAP_HEADER]: await passEntrance(alice.email) };
    const response = await app.request(`${ADMIN_URL}/api/config`, { headers });
    expect((await refusal(response)).slice(0, 2)).toEqual([500, 'internal']);
  });

  it('Notesのアドレスには、もう何もない', async () => {
    await ok(call(alice, 'POST', '/session'));
    await expectError(call(alice, 'GET', '/admin/coupons'), 404, 'not_found');
  });
});

it('だれがしたかを、利用者の番号で残す', async () => {
  const { id } = await ok(call<Me>(alice, 'POST', '/session'));
  await ok(manage<CreatedCoupon>('POST', '/coupons', { memo: '', yen: 500, months: 0, people: 1 }));
  const { slug } = await createBlankProject(alice, 'Notes');
  const note = await ok(
    call<NoteSummary>(alice, 'POST', `/projects/${slug}/notes`, { title: '写真' }),
  );
  await ok(call(alice, 'PUT', `/projects/${slug}/notes/${note.id}/publication`));
  await ok(manage('POST', `/notes/publications/${note.id}/stop`, { reason: '無断転載' }));
  const { rows } = await database.pool.query(
    'select created_by as "by" from account.coupons union all select stopped_by from publication_stops',
  );
  expect(rows).toEqual([{ by: id }, { by: id }]);
});

it('画面のファイルも、入口を通った人にだけ渡す。動いているかだけは、だれにでも答える', async () => {
  const dist = await mkdtemp(join(tmpdir(), 'brainoid-dist-'));
  try {
    for (const name of ['index', 'account', 'drive', 'admin']) {
      await writeFile(join(dist, `${name}.html`), name);
    }
    const app = startAdmin({ WEB_DIST: dist });
    const open = (url: string, headers = {}) => app.request(url, { headers });
    const passed = { [IAP_HEADER]: await passEntrance(alice.email) };
    expect((await open(`${ADMIN_URL}/people`)).status).toBe(403);
    expect((await open(`${ADMIN_URL}/assets/app.js`)).status).toBe(403);
    expect(await (await open(`${ADMIN_URL}/people`, passed)).text()).toBe('admin');
    // Cloud Runの別の名前で開いたら、決めたアドレスへ送る。ほかのサイトへは送らない。
    for (const path of ['/people', '//evil.example/']) {
      const moved = await open(`https://x.run.app${path}`, passed);
      expect([moved.status, moved.headers.get('Location')]).toEqual([302, ADMIN_URL + path]);
    }
    for (const path of ['/api/health', '/api/ready']) {
      expect((await open(`https://x.run.app${path}`)).status).toBe(200);
    }
  } finally {
    await rm(dist, { recursive: true });
  }
});

it('本番では、入口が守っているサーバーの名前がなければ起動しない', () => {
  const production = { NODE_ENV: 'production' };
  expect(() => parseAdminEnv(production)).toThrow('IAP_AUDIENCE');
  expect(() => parseAdminEnv({ ...production, IAP_AUDIENCE: 'brainoid-admin' })).toThrow();
  const IAP_AUDIENCE = '/projects/1/locations/asia-northeast1/services/brainoid-admin';
  expect(parseAdminEnv({ ...production, IAP_AUDIENCE })).toMatchObject({ IAP_AUDIENCE });
});
