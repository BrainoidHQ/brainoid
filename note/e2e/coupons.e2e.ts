import { expect, test } from '@playwright/test';
import {
  expectAccessible,
  openAs,
  query,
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
  await alice.goto('/account');
  await signIn(alice, 'alice@example.com');
  await expect(alice.getByText('無料プラン')).toBeVisible();
  await expect(alice.getByText('今月使えるAIの残りは100%です。')).toBeVisible();
  await alice.getByRole('link', { name: 'クーポンを開く' }).click();
  await expect(alice).toHaveURL(/\/account\/coupons$/);
  await expectAccessible(alice);

  await alice.getByLabel('渡す人のメモ').fill('ボブさん');
  await alice.getByLabel('無料で使える期間').selectOption('1年');
  await alice.getByRole('button', { name: 'クーポンを作る' }).click();
  const link = await alice.getByLabel('このリンクを送ってください').inputValue();
  expect(link).toMatch(/\/coupon#[\w-]{43}$/);
  await alice.getByRole('button', { name: 'リンクをコピー' }).click();
  await expect(alice.getByRole('status').filter({ hasText: 'コピーしました' })).toBeVisible();
  await expect(alice.getByRole('listitem').filter({ hasText: 'ボブさん' })).toContainText(
    '1人のうち0人が使いました',
  );
  await expectAccessible(alice);

  const { page: bob, problems: bobProblems } = await openAs(browser);
  await bob.goto(link);
  await expect(bob.getByRole('heading', { level: 1 })).toHaveText(
    'AIプランを1年無料で使えるクーポン',
  );
  await expect(bob.getByText('ボブさん')).toHaveCount(0);
  await expectAccessible(bob);
  await signIn(bob, 'bob@example.com');
  await expect(bob.getByText('bob@example.comで使います。')).toBeVisible();
  await bob.getByRole('button', { name: 'クーポンを使う' }).click();
  await expect(bob.getByRole('heading', { level: 1 })).toHaveText(
    'AIプランを使えるようになりました',
  );
  await expectAccessible(bob);

  await bob.getByRole('link', { name: 'Brainoid Noteを開く' }).click();
  await bob.getByLabel('新しいプロジェクトの名前').fill('ボブのノート');
  await bob.keyboard.press('Enter');
  await expect(bob.getByRole('heading', { level: 1 })).toHaveText('ボブのノート');
  await bob.getByRole('link', { name: 'アカウント' }).click();
  await expect(bob.getByText(/^AIプラン（\d{4}年\d+月\d+日まで。/)).toBeVisible();
  // 運営する人でなければ、クーポンの画面には入れない。
  await expect(bob.getByRole('link', { name: 'クーポンを開く' })).toHaveCount(0);
  await bob.goto('/account/coupons');
  await expect(bob).toHaveURL(/\/account$/);
  await expectAccessible(bob);

  await alice.reload();
  const used = alice.getByRole('listitem').filter({ hasText: 'ボブさん' });
  await expect(used).toContainText('1人のうち1人が使いました。使い終わりました。');
  await expect(used).toContainText(/bob：\d{4}年\d+月\d+日まで/);
  expect([...aliceProblems, ...bobProblems]).toEqual([]);
});

test('取り消したクーポンや、欠けたリンクは、使えないと伝える', async ({ browser }) => {
  const { page, problems } = await openAs(browser);
  await page.goto('/account');
  await signIn(page, 'alice@example.com');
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
  expect(await query('select 1 from plan_grants')).toEqual([]);
  expect([...problems, ...carolProblems]).toEqual([]);
});
