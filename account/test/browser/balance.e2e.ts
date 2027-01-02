import { expect, test } from '@playwright/test';
import {
  body,
  expectAccessible,
  invite,
  openNote,
  query,
  resetDatabase,
  start,
  startSync,
} from '../../../app/test/browser/tools.ts';
import { ADMIN_URL } from '../../../app/test/playwright.config.ts';

let stopSync: () => Promise<void>;
test.beforeAll(async () => {
  ({ stop: stopSync } = await startSync());
});
test.afterAll(() => stopSync());
test.beforeEach(resetDatabase);

test('使った分だけ残高が減り、何に使ったかがわかる。自動で動くAIの上限を変えられる', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  await page.goto('/account');
  const amount = page.locator('.amount');
  await expect(amount).toHaveText('1,250円');
  await expect(page.getByText(/^お試し分 1,250円（\d{4}年\d+月\d+日まで）/)).toBeVisible();
  await expect(page.getByText('今月はまだ利用していません。')).toBeVisible();
  await expectAccessible(page);

  await openNote(page, '相談');
  await body(page).click();
  await page.keyboard.type('@AI 何を書いた？');
  await page.keyboard.press('Enter');
  await expect(body(page)).toContainText('以上です。');
  await page.goto('/account#balance');
  await expect(amount).toHaveText('1,249円');
  const use = page.getByRole('listitem').filter({ hasText: '@AI への質問' });
  await expect(use).toContainText(/\d円/);
  await page.getByRole('button', { name: '履歴を見る' }).click();
  await expect(use.getByRole('link', { name: '相談' })).toBeVisible();
  await expectAccessible(page);

  await expect(page.getByText('月500円まで利用します。今月の利用額は0円です。')).toBeVisible();
  await page.getByRole('button', { name: '上限を変更' }).click();
  await page.getByLabel('1か月の上限（円）').fill('0');
  await expectAccessible(page);
  await page.getByRole('button', { name: '上限を保存' }).click();
  await expect(page.getByText('上限が0円のため、自動実行は行われません。')).toBeVisible();

  await use.getByRole('link', { name: '相談' }).click();
  await expect(page).toHaveURL(/\/notes\//);
  expect(problems).toEqual([]);
});

test('残高が少なくなると、画面の上で1度だけ知らせる。運営する人は、残高を足せる', async ({
  browser,
}) => {
  const { page: alice, problems: aliceProblems } = await start(browser);
  const { page: bob, problems: bobProblems } = await invite(browser, alice);
  await bob.goto('/account');
  await expect(bob.locator('.amount')).toHaveText('1,250円');
  await query(
    `update account.credits set remaining = 80000000
     where person_id = (select id from users where email = 'bob@example.com')`,
  );
  await query('update account.accounts set low_at = now()');
  await bob.goto('/');
  const notice = bob.getByRole('complementary', { name: 'アカウントからのお知らせ' });
  await expect(notice).toContainText('残高が少なくなったため');
  await expectAccessible(bob);
  await notice.getByRole('link', { name: '残高を見る' }).click();
  await expect(bob.locator('.amount')).toHaveText('80円');
  await expect(bob.getByText('残高が100円を下回ったため、現在は停止しています。')).toBeVisible();
  await bob.goto('/');
  await expect(bob.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(notice).toHaveCount(0);

  await alice.goto(`${ADMIN_URL}/people`);
  await alice.getByRole('button', { name: 'bobさんの残高を追加' }).click();
  const dialog = alice.getByRole('dialog', { name: 'bobさんの残高を追加しますか？' });
  await dialog.getByLabel('追加する額（円）').fill('20000');
  await dialog.getByRole('button', { name: '残高を追加' }).click();
  await expect(dialog.getByRole('alert')).toContainText('10,000円まで');
  await expectAccessible(alice);
  await dialog.getByLabel('追加する額（円）').fill('500');
  await dialog.getByRole('button', { name: '残高を追加' }).click();
  await expect(
    alice.getByRole('status').filter({ hasText: 'bobさんの残高を500円追加しました' }),
  ).toBeVisible();
  await expect(alice.getByRole('listitem').filter({ hasText: 'bob@example.com' })).toContainText(
    '残高 580円',
  );
  await bob.goto('/account');
  await expect(bob.locator('.amount')).toHaveText('580円');
  expect([...aliceProblems, ...bobProblems]).toEqual([]);
});

test('毎日動くエージェントは、承認する前に費用の目安を見せ、足りなければ上限を上げられる', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  await openNote(page, 'ニュース係');
  await body(page).click();
  await page.keyboard.type('ニュースを3つまでまとめる');
  await page.getByLabel('種類').selectOption('エージェント');
  await page.locator('.facts').getByRole('combobox', { name: 'いつ' }).fill('毎朝7時');
  await page.keyboard.press('Enter');
  const agent = page.getByRole('region', { name: 'エージェント' });
  await expect(agent).toContainText('1回50円で、月に30回なら1,500円です。');
  await expect(agent).toContainText('（月500円）を超えるため、月の途中で停止します。');
  await expectAccessible(page);
  await agent.getByRole('button', { name: '上限を月1,500円に上げる' }).click();
  await expect(agent).not.toContainText('月の途中で停止します');
  await agent.getByLabel('Webも調べる').uncheck();
  await expect(agent).toContainText('1回10円で、月に30回なら300円です。');
  await page.goto('/account');
  await expect(page.getByText('月1,500円まで利用します。')).toBeVisible();
  expect(problems).toEqual([]);
});
