import { expect, test } from '@playwright/test';
import { expectAccessible, openAs, resetDatabase, signIn, startSync } from './tools.ts';

let stopSync: () => Promise<void>;
test.beforeAll(async () => {
  ({ stop: stopSync } = await startSync());
});
test.afterAll(() => stopSync());
test.beforeEach(resetDatabase);

test('プロジェクトを書いて作り、友達を招待し、一緒に使う', async ({ browser }) => {
  const { page: alice, problems: aliceProblems } = await openAs(browser);
  await alice.goto('/');
  await expectAccessible(alice);
  await signIn(alice, 'alice@example.com');

  // 開いたらすぐ書ける。名前を書いてEnterだけで作れる。
  await expect(alice.getByLabel('新しいプロジェクトの名前')).toBeFocused();
  await expectAccessible(alice);
  await alice.keyboard.type('読書メモ');
  await alice.keyboard.press('Enter');
  await expect(alice.getByRole('heading', { level: 1 })).toHaveText('読書メモ');
  await expectAccessible(alice);

  await alice.getByRole('link', { name: '設定' }).click();
  await alice.getByRole('button', { name: '招待リンクを作る' }).click();
  const link = await alice.getByLabel('このリンクを送ってください').inputValue();
  expect(link).toMatch(/\/invite#[\w-]{43}$/);
  await expectAccessible(alice);

  const { page: bob, problems: bobProblems } = await openAs(browser);
  await bob.goto(link);
  await expect(bob.getByRole('heading', { level: 1 })).toHaveText('読書メモ');
  await expect(bob.getByText('aliceさんが、このプロジェクトに招待しています。')).toBeVisible();
  await signIn(bob, 'bob@example.com');
  await bob.getByRole('button', { name: '参加する' }).click();
  await bob.getByRole('link', { name: '設定' }).click();
  await expect(bob.getByRole('listitem').filter({ hasText: 'alice' })).toContainText('所有者');
  await expect(bob.getByText('alice@example.com')).toHaveCount(0);
  await expect(bob.getByRole('heading', { name: '招待リンク' })).toHaveCount(0);

  await alice.reload();
  await expect(alice.getByText('1人が参加しました')).toBeVisible();
  await alice.getByRole('button', { name: 'bobを所有者にする' }).click();
  await expect(alice.getByRole('listitem').filter({ hasText: 'bob' })).toContainText('所有者');
  await bob.reload();
  await expect(bob.getByRole('heading', { name: '招待リンク' })).toBeVisible();

  expect([...aliceProblems, ...bobProblems]).toEqual([]);
});

test('URLの名前を変え、削除し、元に戻す', async ({ browser }) => {
  const { page, problems } = await openAs(browser);
  await page.goto('/');
  await signIn(page, 'alice@example.com');
  await page.getByLabel('新しいプロジェクトの名前').fill('My Notes');
  await page.getByRole('button', { name: '作る' }).click();
  await expect(page).toHaveURL(/\/my-notes$/);
  await page.getByRole('link', { name: '設定' }).click();
  await expect(page).toHaveURL(/\/my-notes\/-\/settings$/);

  await page.getByLabel('URLの名前').fill('API');
  await page.getByRole('button', { name: '変更を保存' }).click();
  await expect(page.getByRole('alert')).toContainText('半角の英小文字');
  await page.getByLabel('URLの名前').fill('notes');
  await page.getByRole('button', { name: '変更を保存' }).click();
  await expect(page).toHaveURL(/\/notes\/-\/settings$/);

  await page.getByRole('button', { name: 'プロジェクトから抜ける' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '抜ける' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText(
    '所有者が1人もいなくなります',
  );
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('button', { name: 'プロジェクトを削除' }).click();
  await expectAccessible(page);
  await page.getByRole('dialog').getByRole('button', { name: '削除' }).click();
  await expect(page.getByRole('heading', { name: 'プロジェクト', exact: true })).toBeVisible();
  await expect(page.getByText('My Notes')).toHaveCount(0);

  await page.getByRole('link', { name: 'アカウント' }).click();
  await expect(page.getByRole('heading', { name: '削除したプロジェクト' })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: '元に戻す' }).click();
  await expect(page.getByRole('button', { name: '元に戻す' })).toHaveCount(0);
  await page.getByRole('link', { name: 'My Notes' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('My Notes');
  expect(problems).toEqual([]);
});

test('招待されていない人は入れず、使えないリンクはそう伝える', async ({ browser }) => {
  const { page, problems } = await openAs(browser);
  await page.goto('/');
  await signIn(page, 'stranger@example.com');
  await expect(page.getByRole('heading', { name: '招待が必要です' })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: '別のアカウントでログイン' }).click();
  await expect(page.getByLabel('開発用のメールアドレス')).toBeVisible();

  await page.goto('/invite#nonsense');
  await expect(page.getByRole('alert')).toContainText('この招待リンクは使えません');
  await page.goto('about:blank');
  await page.goto('/invite');
  await expect(page.getByText('リンクの一部が欠けています')).toBeVisible();
  expect(problems).toEqual([]);
});
