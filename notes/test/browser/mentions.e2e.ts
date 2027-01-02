import { expect, test } from '@playwright/test';
import {
  body,
  expectAccessible,
  invite,
  lines,
  openNote,
  resetDatabase,
  type Sync,
  start,
  startSync,
  stored,
} from '../../../app/test/browser/tools.ts';

let sync: Sync | null = null;
test.beforeEach(async () => {
  await resetDatabase();
  sync = await startSync();
});
test.afterEach(async () => {
  await sync?.stop();
  sync = null;
});

test('「@」で人の名前を選ぶと、色のついた文字になる。名前が変わっても、だれのことかわかる', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  const guest = await invite(browser, page);
  await openNote(page, '会議');
  await openNote(guest.page, '会議');
  await body(page).click();
  await page.keyboard.type('@');
  const options = page.getByRole('listbox', { name: 'メンションする相手' }).getByRole('option');
  await expect(options).toHaveText([/^@AI/, /^@alice/, /^@bob/]);
  await expectAccessible(page);
  await page.keyboard.type('b');
  await expect(options).toHaveText([/^@bob/]);
  // 候補が出ている間のEnterは、選ぶだけ。
  await page.keyboard.press('Enter');
  await page.keyboard.type('が調べる');
  await page.keyboard.press('Enter');
  await page.keyboard.type('@bobさん、よろしく');
  await page.keyboard.press('Enter');
  await page.keyboard.type('@carol と a@bob.example は、だれでもない');
  await page.keyboard.press('Enter');
  await expect(page.locator('.to-person')).toHaveText(['@bob', '@bob']);
  await expect(guest.page.locator('.to-person')).toHaveText(['@bob', '@bob']);
  await expect(page.locator('.to-ai')).toHaveCount(0);
  await expectAccessible(page);
  for (const n of [0, 1, 2]) expect((await lines(page).nth(n).boundingBox())?.height).toBe(28);
  await expect
    .poll(() => stored('会議'))
    .toBe('@bob が調べる\n@bobさん、よろしく\n@carol と a@bob.example は、だれでもない\n');

  // 押しても、何も起きない。
  await page.locator('.to-person').first().click();
  await expect(page).toHaveURL(/%E4%BC%9A%E8%AD%B0$/);

  await guest.page.getByRole('link', { name: 'アカウント' }).click();
  await guest.page.getByLabel('ユーザー名').fill('robert');
  await guest.page.getByRole('button', { name: '変更を保存' }).click();
  await expect(guest.page.getByText('保存しました')).toBeVisible();
  await page.reload();
  const first = page.locator('.to-person').first();
  await expect(first.locator(':scope > :first-child')).toHaveText('@robert');
  await expect(first).toHaveAttribute('title', '以前の名前は@bob');
  expect(await stored('会議')).toContain('@bob が調べる');
  expect([...problems, ...guest.problems]).toEqual([]);
});

test('エージェントのノートの名前を変えると、メンションも書き換わる', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '調べもの係');
  await page.getByLabel('種類').selectOption('エージェント');
  await expect(page.getByRole('region', { name: 'エージェント' })).toContainText(
    '依頼したい内容を',
  );
  await body(page).click();
  await page.keyboard.type('本を探す');
  await expect.poll(() => stored('調べもの係')).toContain('本を探す');
  await openNote(page, '相談');
  await body(page).click();
  await page.keyboard.type('@調べ');
  await page.getByRole('option', { name: '@調べもの係' }).click();
  await page.keyboard.type('へ頼みたいこと');
  await page.keyboard.press('Shift+Enter');
  // 候補から選ばなくても、名前の最後まで打って空白を入れれば、同じになる。
  await page.keyboard.type('これも @調べもの係 と相談');
  await expect(page.locator('.to-ai')).toHaveCount(2);
  await expect
    .poll(() => stored('相談'))
    .toBe('@[[調べもの係]] へ頼みたいこと\nこれも @[[調べもの係]] と相談');
  await page.locator('.to-ai').first().click();
  await expect(page.getByLabel('タイトル')).toHaveValue('調べもの係');
  await page.getByLabel('タイトル').fill('図書係');
  await page.keyboard.press('Enter');
  await expect
    .poll(() => stored('相談'))
    .toBe('@[[図書係]] へ頼みたいこと\nこれも @[[図書係]] と相談');
  await openNote(page, '相談');
  await expect(page.locator('.to-ai')).toHaveText(['@[[図書係]]', '@[[図書係]]']);
  expect(problems).toEqual([]);
});
