import { expect, test } from '@playwright/test';
import { ACCOUNT_URL, ADMIN_URL } from './playwright.config.ts';
import {
  expectAccessible,
  openAs,
  register,
  resetDatabase,
  signIn,
  startSync,
  type Visitor,
} from './tools.ts';

let stopSync: () => Promise<void>;
test.beforeAll(async () => {
  ({ stop: stopSync } = await startSync());
});
test.afterAll(() => stopSync());
test.beforeEach(resetDatabase);

test('クーポンを作って友達に渡し、友達が自分のプロジェクトで使い始める', async ({ browser }) => {
  const { page: alice, problems: aliceProblems } = await openAs(browser);
  await alice.goto('/');
  await register(alice, 'alice@example.com');
  await alice.goto(ADMIN_URL);
  await alice.getByRole('link', { name: 'クーポンを開く' }).click();
  await expect(alice).toHaveURL(`${ADMIN_URL}/coupons`);
  await expectAccessible(alice);

  await alice.getByLabel('渡す人のメモ').fill('ボブさん');
  await alice.getByLabel('渡す残高（1人分）').selectOption('3,000円');
  await alice.getByRole('button', { name: 'クーポンを作る' }).click();
  const link = await alice.getByLabel('このリンクを送ってください').inputValue();
  expect(link.startsWith(`${ACCOUNT_URL}/coupon#`)).toBe(true);
  await alice.getByRole('button', { name: 'リンクをコピー' }).click();
  await expect(alice.getByRole('status').filter({ hasText: 'コピーしました' })).toBeVisible();
  await expect(alice.getByRole('listitem').filter({ hasText: 'ボブさん' })).toContainText(
    '1人のうち0人が使いました',
  );
  await expectAccessible(alice);

  const { page: bob, problems: bobProblems } = await openAs(browser);
  await bob.goto(link);
  await expect(bob.getByRole('heading', { level: 1 })).toHaveText('AIの残高3,000円分のクーポン');
  await expect(bob.getByText('ボブさん')).toHaveCount(0);
  await expectAccessible(bob);
  await signIn(bob, 'bob@example.com');
  await expect(bob.getByText('bob@example.comで使います。')).toBeVisible();
  await bob.getByRole('button', { name: 'クーポンを使う' }).click();
  await expect(bob.getByRole('heading', { level: 1 })).toHaveText('AIの残高が3,000円増えました');
  await expect(bob.getByText('残高は4,250円です。')).toBeVisible();
  await expectAccessible(bob);

  await bob.getByRole('link', { name: 'Brainoid Notesを開く' }).click();
  await bob.getByLabel('新しいプロジェクトの名前').fill('ボブのノート');
  await bob.keyboard.press('Enter');
  await expect(bob.getByRole('heading', { level: 1 })).toHaveText('ボブのノート');
  await bob.getByRole('link', { name: 'アカウント' }).click();
  await expect(bob.locator('.amount')).toHaveText('4,250円');
  await expect(bob.getByText(/^もらった分 3,000円（\d{4}年\d+月\d+日まで）/)).toBeVisible();
  await expectAccessible(bob);

  await alice.reload();
  const used = alice.getByRole('listitem').filter({ hasText: 'ボブさん' });
  await expect(used).toContainText('1人のうち1人が使いました。使い終わりました。');
  await expect(used).toContainText('使った人：bob');
  expect([...aliceProblems, ...bobProblems]).toEqual([]);
});

test('取り消したクーポンや、欠けたリンクは、使えないと伝える', async ({ browser }) => {
  const { page, problems } = await openAs(browser);
  await page.goto('/');
  await register(page, 'alice@example.com');
  await page.goto(ADMIN_URL);
  await page.getByRole('link', { name: 'クーポンを開く' }).click();
  await page.getByLabel('渡す人のメモ').fill('キャロルさん');
  await page.getByRole('button', { name: 'クーポンを作る' }).click();
  const link = await page.getByLabel('このリンクを送ってください').inputValue();
  await page.getByRole('button', { name: 'キャロルさんを取り消す' }).click();
  await expect(page.getByLabel('このリンクを送ってください')).toHaveCount(0);
  await expect(page.getByRole('listitem').filter({ hasText: 'キャロルさん' })).toContainText(
    '取り消しました',
  );

  const { page: carol, problems: carolProblems }: Visitor = await openAs(browser);
  await carol.goto(link);
  await expect(carol.getByRole('heading', { level: 1 })).toHaveText('クーポンを使えません');
  await expect(carol.getByRole('alert')).toContainText('このクーポンは使えません');
  await carol.goto('about:blank');
  await carol.goto('/coupon');
  await expect(carol.getByText('リンクの一部が欠けています')).toBeVisible();
  expect([...problems, ...carolProblems]).toEqual([]);
});
