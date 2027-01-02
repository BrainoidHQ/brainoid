import { expect, test } from '@playwright/test';
import {
  body,
  changeConfig,
  expectAccessible,
  invite,
  openAs,
  openNote,
  query,
  resetDatabase,
  start,
  startSync,
  stored,
} from '../../../app/test/browser/tools.ts';
import { ADMIN_SERVER, ADMIN_URL } from '../../../app/test/playwright.config.ts';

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

  await alice.goto(ADMIN_URL);
  await expectAccessible(alice);
  await alice.getByRole('link', { name: '利用者を開く' }).click();
  await expect(alice).toHaveURL(`${ADMIN_URL}/people`);
  const people = alice.getByRole('listitem');
  await expect(people).toHaveCount(2);
  await expect(people.filter({ hasText: 'alice@example.com' })).toContainText('運営者');
  await expect(alice.getByText('残しておきたい文章')).toHaveCount(0);
  await expectAccessible(alice);

  await alice.getByRole('button', { name: '書き込み量' }).click();
  await alice.getByLabel('利用者を検索').fill('BOB@');
  await alice.getByRole('button', { name: '検索' }).click();
  await expect(people).toHaveCount(1);
  await expect(people).toContainText('0.1MB未満');
  // 探した言葉はメールアドレスのこともあるので、URLには出さない。
  await expect(alice).toHaveURL(`${ADMIN_URL}/people`);

  await alice.getByRole('button', { name: 'bobさんの利用を停止' }).click();
  const dialog = alice.getByRole('dialog', { name: 'bobさんの利用を停止しますか？' });
  await expect(dialog.getByLabel('停止する理由')).toBeFocused();
  await dialog.getByRole('button', { name: '利用を停止' }).click();
  await expect(dialog.getByRole('alert')).toContainText('停止する理由を入力してください');
  await expectAccessible(alice);
  await dialog.getByLabel('停止する理由').fill('自動で大量に書き込んでいるため');
  await dialog.getByRole('button', { name: '利用を停止' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    alice.getByRole('status').filter({ hasText: 'bobさんの利用を停止しました' }),
  ).toBeVisible();
  await expect(people).toContainText('理由：自動で大量に書き込んでいるため');

  // 読み込み直さなくても、書いている途中の画面が切り替わる。
  await expect(bob.getByRole('heading', { level: 1 })).toHaveText('利用が停止されています');
  await expect(bob.getByText('理由：自動で大量に書き込んでいるため')).toBeVisible();
  await expect(bob.getByRole('link', { name: 'support@example.com' })).toHaveAttribute(
    'href',
    /^mailto:support@example\.com\?/,
  );
  await expectAccessible(bob);
  await bob.goto('/account');
  await expect(bob.getByRole('heading', { level: 1 })).toHaveText('利用が停止されています');

  await alice.getByLabel('利用者を検索').fill('');
  await alice.getByRole('button', { name: '検索' }).click();
  await alice.getByRole('button', { name: '停止中の利用者' }).click();
  await expect(people).toHaveCount(1);
  await alice.getByRole('button', { name: 'bobさんの利用を再開' }).click();
  await expect(alice.getByText('利用を停止している人はいません')).toBeVisible();
  await expectAccessible(alice);

  await openNote(bob, '感想');
  await expect(body(bob)).toHaveText('残しておきたい文章');
  await body(bob).click();
  await bob.keyboard.press('End');
  await bob.keyboard.type('の続き');
  await expect.poll(() => stored('感想')).toBe('残しておきたい文章の続き');
  expect([...aliceProblems, ...bobProblems]).toEqual([]);
});

test('自動で止めた人は、戻る時刻がわかり、止め続けることもできる', async ({ browser }) => {
  const { page: alice, problems } = await start(browser);
  await invite(browser, alice);
  await query(
    `update users set disabled_at = now(), disabled_until = now() + interval '1 day',
     disabled_reason = '多すぎる操作' where email = 'bob@example.com'`,
  );
  await alice.goto(`${ADMIN_URL}/people`);
  const bob = alice.getByRole('listitem').filter({ hasText: 'bob@example.com' });
  await expect(bob).toContainText(/自動で停止しました。.+に再開されます。理由：多すぎる操作/);
  await expectAccessible(alice);
  await alice.getByRole('button', { name: 'bobさんの利用を停止し続ける' }).click();
  await alice.getByLabel('停止する理由').fill('攻撃のため');
  await alice.getByRole('button', { name: '利用を停止', exact: true }).click();
  await expect(bob).toContainText('理由：攻撃のため');
  await expect(bob).not.toContainText('自動で停止しました');
  await expect(alice.getByRole('button', { name: 'bobさんの利用を再開' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('問い合わせの窓口を決めていなければ、止める前に知らせる', async ({ browser }) => {
  const { page: alice, problems } = await start(browser);
  await invite(browser, alice);
  await changeConfig(alice, { contactEmail: null }, ADMIN_SERVER);
  await alice.goto(`${ADMIN_URL}/people`);
  await alice.getByRole('button', { name: 'bobさんの利用を停止' }).click();
  await expect(alice.getByRole('dialog')).toContainText('CONTACT_EMAIL');
  await expectAccessible(alice);
  await alice.getByRole('button', { name: 'キャンセル' }).click();
  await expect(alice.getByRole('dialog')).toHaveCount(0);
  await expect(alice.getByRole('button', { name: 'bobさんの利用を停止' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('管理画面は、ほかの画面からはつながない。Brainoidにログインしていなくても使える', async ({
  browser,
}) => {
  const { page: operator, problems: operatorProblems } = await openAs(browser);
  // 入口は通れても、だれがしたかを残せないので、先に使い始めてもらう。
  await operator.goto(`${ADMIN_URL}/people`);
  await expect(operator.getByRole('alert')).toContainText(
    '先に、alice@example.comでBrainoid Notesに登録してください',
  );
  await expectAccessible(operator);

  const { page: alice, problems: aliceProblems } = await start(browser);
  await alice.goto('/account');
  await expect(alice.getByRole('heading', { name: 'ユーザー名' })).toBeVisible();
  await expect(alice.locator('a[href*="admin"]')).toHaveCount(0);
  await alice.goto('/admin/people');
  await expect(alice).toHaveURL('/');
  await expect(alice.getByRole('heading', { level: 1 })).toHaveText('プロジェクト');

  await operator.getByRole('button', { name: 'もう一度試す' }).click();
  await expect(operator.getByRole('heading', { level: 1 })).toHaveText('利用者');
  await expect(operator.getByRole('listitem')).toHaveCount(1);
  await operator.getByRole('link', { name: '管理画面' }).click();
  await expect(operator).toHaveURL(`${ADMIN_URL}/`);
  await expect(operator.getByRole('heading', { level: 1 })).toHaveText('管理画面');
  await operator.goto(`${ADMIN_URL}/nowhere`);
  await expect(operator).toHaveURL(`${ADMIN_URL}/`);
  expect([...operatorProblems, ...aliceProblems]).toEqual([]);
});

test('入口のログインが切れたら、読み込み直すように伝える。書きかけは消さない', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  await page.goto(`${ADMIN_URL}/coupons`);
  await page.getByLabel('渡す相手のメモ').fill('書きかけ');
  // 入口は、画面のプログラムが呼んだときは、JSONではない401を返す。
  await page.route('**/api/coupons', async (route) => {
    expect(route.request().headers()['x-requested-with']).toBe('XMLHttpRequest');
    await route.fulfill({ status: 401, contentType: 'text/html', body: 'Invalid IAP credentials' });
  });
  await page.getByRole('button', { name: 'クーポンを作成' }).click();
  await expect(page.getByRole('alert')).toContainText('ログインの有効期限が切れました');
  await expect(page.getByLabel('渡す相手のメモ')).toHaveValue('書きかけ');
  await expectAccessible(page);
  expect(problems).toEqual([]);
});
