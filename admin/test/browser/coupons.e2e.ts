import { expect, test } from '@playwright/test';
import {
  expectAccessible,
  openAs,
  query,
  register,
  resetDatabase,
  signIn,
  startSync,
  type Visitor,
} from '../../../app/test/browser/tools.ts';
import { ACCOUNT_URL, ADMIN_URL } from '../../../app/test/playwright.config.ts';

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

  await alice.getByLabel('渡す相手のメモ').fill('ボブさん');
  await alice.getByLabel('残高（1人あたり）').selectOption('3,000円');
  await alice.getByRole('button', { name: 'クーポンを作成' }).click();
  const link = await alice.getByLabel('このリンクを送ってください').inputValue();
  expect(link.startsWith(`${ACCOUNT_URL}/coupon#`)).toBe(true);
  await alice.getByRole('button', { name: 'リンクをコピー' }).click();
  await expect(alice.getByRole('status').filter({ hasText: 'コピーしました' })).toBeVisible();
  await expect(alice.getByRole('listitem').filter({ hasText: 'ボブさん' })).toContainText(
    '1人中0人が利用しました',
  );
  await expectAccessible(alice);

  const { page: bob, problems: bobProblems } = await openAs(browser);
  await bob.goto(link);
  await expect(bob.getByRole('heading', { level: 1 })).toHaveText('AIの残高3,000円分のクーポン');
  await expect(bob.getByText('ボブさん')).toHaveCount(0);
  await expectAccessible(bob);
  await signIn(bob, 'bob@example.com');
  await expect(bob.getByText('bob@example.comで利用します。')).toBeVisible();
  await bob.getByRole('button', { name: 'クーポンを使う' }).click();
  await expect(bob.getByRole('heading', { level: 1 })).toHaveText(
    'AIの残高が3,000円分追加されました',
  );
  await expect(bob.getByText('残高は4,250円です。')).toBeVisible();
  await expectAccessible(bob);

  await bob.getByRole('link', { name: 'Brainoid Notesを開く' }).click();
  await bob.getByLabel('新しいプロジェクトの名前').fill('ボブのノート');
  await bob.keyboard.press('Enter');
  await expect(bob.getByRole('heading', { level: 1 })).toHaveText('ボブのノート');
  await bob.getByRole('link', { name: 'アカウント' }).click();
  await expect(bob.locator('.amount')).toHaveText('4,250円');
  await expect(bob.getByText(/^受け取った分 3,000円（\d{4}年\d+月\d+日まで）/)).toBeVisible();
  await expectAccessible(bob);

  await alice.reload();
  const used = alice.getByRole('listitem').filter({ hasText: 'ボブさん' });
  await expect(used).toContainText('1人中1人が利用しました。すべて利用済みです。');
  await expect(used).toContainText('利用した人：bob');
  expect([...aliceProblems, ...bobProblems]).toEqual([]);
});

test('使い始めたあとに、もらったコードを打ち込んで、Brainoid Plusを無料で使う', async ({
  browser,
}) => {
  const { page: alice, problems: aliceProblems } = await openAs(browser);
  await alice.goto('/');
  await register(alice, 'alice@example.com');
  await alice.goto(`${ADMIN_URL}/coupons`);
  await alice.getByLabel('渡す相手のメモ').fill('自分');
  await alice.getByLabel('Plusの期間（1人あたり）').selectOption('3か月');
  await alice.getByLabel('残高（1人あたり）').selectOption('なし');
  await alice.getByRole('button', { name: 'クーポンを作成' }).click();
  await expect(alice.getByRole('listitem').filter({ hasText: '自分' })).toContainText(
    'Plus 3か月。1人中0人が利用しました',
  );
  const code = await alice.locator('code').innerText();
  expect(code).toMatch(/^(\w{4}-){3}\w{4}$/);
  await expectAccessible(alice);

  await alice.goto(`${ACCOUNT_URL}/account`);
  const plus = alice.locator('section').filter({ hasText: 'Brainoid Plus' });
  await expect(plus).toContainText('月額680円（税込）のプランです');
  await expect(plus.getByRole('listitem').filter({ hasText: '無料プランは' })).toHaveText([
    '画像や録音を合計30GBまで保存できます（無料プランは1GB）',
    '自分のプロジェクトのノートの履歴が1年間残ります（無料プランは30日間）',
    '1件2GBまでの録音や動画から議事録を作成できます（無料プランは200MB）',
  ]);
  await expectAccessible(alice);
  await alice.getByLabel('クーポンコード').fill(`${code.slice(0, -1)}`);
  await alice.getByRole('button', { name: '内容を確認' }).click();
  await expect(alice.getByRole('heading', { level: 1 })).toHaveText('クーポンを利用できません');
  await alice.getByRole('link', { name: 'アカウントの画面でコードを入力し直す' }).click();
  await alice.getByLabel('クーポンコード').fill(code.toLowerCase().replaceAll('-', ''));
  await alice.keyboard.press('Enter');
  await expect(alice.getByRole('heading', { level: 1 })).toHaveText(
    'Brainoid Plus 3か月分のクーポン',
  );
  await expectAccessible(alice);
  await alice.getByRole('button', { name: 'クーポンを使う' }).click();
  await expect(alice.getByRole('heading', { level: 1 })).toHaveText(
    'Brainoid Plusが3か月分追加されました',
  );
  await expectAccessible(alice);

  await alice.goto(`${ACCOUNT_URL}/account#plus`);
  await expect(plus).toContainText(/\d{4}年\d+月\d+日まで利用できます。/);
  await expectAccessible(alice);
  await alice.goto(`${ADMIN_URL}/people`);
  await expect(alice.getByRole('listitem').filter({ hasText: 'alice' })).toContainText(
    /Plusは\d{4}年\d+月\d+日まで/,
  );

  // 終わる日が近づくと、どの画面でも上で知らせる。見に行けば、もう出ない。
  await query("update account.accounts set plus_until = now() + interval '3 days'");
  await alice.goto('/');
  const notice = alice.getByRole('complementary', { name: 'アカウントからのお知らせ' });
  await expect(notice).toContainText('Brainoid Plusの利用期間がまもなく終了します');
  await expectAccessible(alice);
  await notice.getByRole('link', { name: '終了日を見る' }).click();
  await expect(alice).toHaveURL(`${ACCOUNT_URL}/account#plus`);
  await alice.goto('/');
  await expect(alice.getByRole('link', { name: 'アカウント' })).toBeVisible();
  await expect(notice).toHaveCount(0);
  expect(aliceProblems.filter((problem) => !problem.includes('410'))).toEqual([]);
});

test('取り消したクーポンや、欠けたリンクは、使えないと伝える', async ({ browser }) => {
  const { page, problems } = await openAs(browser);
  await page.goto('/');
  await register(page, 'alice@example.com');
  await page.goto(ADMIN_URL);
  await page.getByRole('link', { name: 'クーポンを開く' }).click();
  await page.getByLabel('渡す相手のメモ').fill('キャロルさん');
  await page.getByRole('button', { name: 'クーポンを作成' }).click();
  const link = await page.getByLabel('このリンクを送ってください').inputValue();
  await page.getByRole('button', { name: 'キャロルさんを取り消す' }).click();
  await expect(page.getByLabel('このリンクを送ってください')).toHaveCount(0);
  await expect(page.getByRole('listitem').filter({ hasText: 'キャロルさん' })).toContainText(
    '取り消し済みです',
  );

  const { page: carol, problems: carolProblems }: Visitor = await openAs(browser);
  await carol.goto(link);
  await expect(carol.getByRole('heading', { level: 1 })).toHaveText('クーポンを利用できません');
  await expect(carol.getByRole('alert')).toContainText('このクーポンは利用できません');
  await carol.goto('about:blank');
  await carol.goto('/coupon');
  await expect(carol.getByText('リンクの一部が欠けています')).toBeVisible();
  expect([...problems, ...carolProblems]).toEqual([]);
});
