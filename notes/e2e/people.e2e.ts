import { expect, test } from '@playwright/test';
import {
  body,
  expectAccessible,
  invite,
  openAs,
  openNote,
  resetDatabase,
  signIn,
  start,
  startSync,
  stored,
} from './tools.ts';

let stopSync: () => Promise<void>;
test.beforeAll(async () => {
  ({ stop: stopSync } = await startSync());
});
test.afterAll(() => stopSync());
test.beforeEach(resetDatabase);

test('使いすぎる人の利用を止めると、開いていた画面に理由が出る。元に戻すと続きから書ける', async ({
  browser,
}) => {
  const { page: alice, problems: aliceProblems } = await start(browser);
  const { page: bob, problems: bobProblems } = await invite(browser, alice);
  await openNote(bob, '感想');
  await body(bob).click();
  await bob.keyboard.type('残しておきたい文章');
  await expect.poll(() => stored('感想')).toBe('残しておきたい文章');

  await alice.goto('/admin');
  await expectAccessible(alice);
  await alice.getByRole('link', { name: '利用者を開く' }).click();
  await expect(alice).toHaveURL('/admin/people');
  const people = alice.getByRole('listitem');
  await expect(people).toHaveCount(2);
  await expect(people.filter({ hasText: 'alice@example.com' })).toContainText('運営者');
  await expect(alice.getByText('残しておきたい文章')).toHaveCount(0);
  await expectAccessible(alice);

  await alice.getByRole('button', { name: '書いた量' }).click();
  await alice.getByLabel('人を探す').fill('BOB@');
  await alice.getByRole('button', { name: '探す' }).click();
  await expect(people).toHaveCount(1);
  await expect(people).toContainText('0.1MB未満');
  // 探した言葉はメールアドレスのこともあるので、URLには出さない。
  await expect(alice).toHaveURL('/admin/people');

  await alice.getByRole('button', { name: 'bobさんの利用を止める' }).click();
  const dialog = alice.getByRole('dialog', { name: 'bobさんの利用を止めますか？' });
  await expect(dialog.getByLabel('止める理由')).toBeFocused();
  await dialog.getByRole('button', { name: '利用を止める' }).click();
  await expect(dialog.getByRole('alert')).toContainText('止める理由を入力してください');
  await expectAccessible(alice);
  await dialog.getByLabel('止める理由').fill('自動で大量に書き込んでいるため');
  await dialog.getByRole('button', { name: '利用を止める' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    alice.getByRole('status').filter({ hasText: 'bobさんの利用を止めました' }),
  ).toBeVisible();
  await expect(people).toContainText('理由：自動で大量に書き込んでいるため');

  // 読み込み直さなくても、書いている途中の画面が切り替わる。
  await expect(bob.getByRole('heading', { level: 1 })).toHaveText('利用が止められています');
  await expect(bob.getByText('理由：自動で大量に書き込んでいるため')).toBeVisible();
  await expect(bob.getByRole('link', { name: 'support@example.com' })).toHaveAttribute(
    'href',
    /^mailto:support@example\.com\?/,
  );
  await expectAccessible(bob);
  await bob.goto('/account');
  await expect(bob.getByRole('heading', { level: 1 })).toHaveText('利用が止められています');

  await alice.getByLabel('人を探す').fill('');
  await alice.getByRole('button', { name: '探す' }).click();
  await alice.getByRole('button', { name: '止めている人' }).click();
  await expect(people).toHaveCount(1);
  await alice.getByRole('button', { name: 'bobさんの利用を元に戻す' }).click();
  await expect(alice.getByText('利用を止めている人はいません')).toBeVisible();
  await expectAccessible(alice);

  await openNote(bob, '感想');
  await expect(body(bob)).toHaveText('残しておきたい文章');
  await body(bob).click();
  await bob.keyboard.press('End');
  await bob.keyboard.type('の続き');
  await expect.poll(() => stored('感想')).toBe('残しておきたい文章の続き');
  expect([...aliceProblems, ...bobProblems]).toEqual([]);
});

test('問い合わせの窓口を決めていなければ、止める前に知らせる', async ({ browser }) => {
  const { page: alice, problems } = await start(browser);
  await invite(browser, alice);
  await alice.route('**/api/config', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), contactEmail: null } });
  });
  await alice.goto('/admin/people');
  await alice.getByRole('button', { name: 'bobさんの利用を止める' }).click();
  await expect(alice.getByRole('dialog')).toContainText('CONTACT_EMAIL');
  await expectAccessible(alice);
  await alice.getByRole('button', { name: 'やめる' }).click();
  await expect(alice.getByRole('dialog')).toHaveCount(0);
  await expect(alice.getByRole('button', { name: 'bobさんの利用を止める' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('管理画面は、運営する人だけが、URLを直接開いて使える', async ({ browser }) => {
  const { page: alice, problems: aliceProblems } = await start(browser);
  const { page: bob, problems: bobProblems } = await invite(browser, alice);
  // 運営する人でも、アカウントの画面からはつながない。
  await alice.goto('/account');
  await expect(alice.getByRole('heading', { name: 'ユーザー名' })).toBeVisible();
  await expect(alice.locator('a[href^="/admin"]')).toHaveCount(0);

  const asked: string[] = [];
  bob.on('request', (request) => asked.push(new URL(request.url()).pathname));
  for (const path of ['', '/people', '/coupons', '/publications']) {
    await bob.goto(`/admin${path}`);
    await expect(bob).toHaveURL('/');
    await expect(bob.getByRole('heading', { level: 1 })).toHaveText('プロジェクト');
  }
  expect(asked.filter((path) => path.startsWith('/api/admin'))).toEqual([]);

  const { page: visitor, problems: visitorProblems } = await openAs(browser);
  await visitor.goto('/admin/people');
  await signIn(visitor, 'alice@example.com');
  await expect(visitor.getByRole('heading', { level: 1 })).toHaveText('利用者');
  await visitor.getByRole('link', { name: '管理画面' }).click();
  await expect(visitor).toHaveURL('/admin');
  await expect(visitor.getByRole('heading', { level: 1 })).toHaveText('管理画面');
  expect([...aliceProblems, ...bobProblems, ...visitorProblems]).toEqual([]);
});
