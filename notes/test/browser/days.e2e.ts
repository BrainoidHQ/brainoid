import { expect, type Page, test } from '@playwright/test';
import {
  body,
  dayTitle,
  expectAccessible,
  openNote,
  query,
  resetDatabase,
  type Sync,
  shortcuts,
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

const menu = (page: Page) => page.getByRole('listbox', { name: '挿入するもの' });

test('今日のノートは、書くまで作られない', async ({ browser }) => {
  const { page, problems } = await start(browser);
  const today = await dayTitle(page);
  await expectAccessible(page);
  await shortcuts(page).getByRole('link', { name: '今日' }).click();
  await expect(page.getByLabel('タイトル')).toHaveValue(today);
  await expect(body(page)).toBeFocused();
  await page.goBack();
  await expect(shortcuts(page)).toBeVisible();
  expect(await query('select title from notes')).toEqual([]);

  await shortcuts(page).getByRole('link', { name: '今日' }).click();
  await expect(body(page)).toBeFocused();
  await page.keyboard.type('晴れ');
  await expect.poll(() => stored(today)).toBe('晴れ');

  // 改名したら、もう今日のノートではない。次に開くと、新しく書ける。
  await page.getByLabel('タイトル').fill('帰省の初日');
  await page.keyboard.press('Enter');
  await expect(page).toHaveTitle('帰省の初日 | Notes');
  await page.getByRole('link', { name: 'Notes', exact: true }).click();
  await shortcuts(page).getByRole('link', { name: '今日' }).click();
  await expect(page.getByLabel('タイトル')).toHaveValue(today);
  await expect(body(page)).toHaveText('');
  expect(problems).toEqual([]);
});

test('日付は、メニューからも、リンクを書きながらでも入る', async ({ browser }) => {
  const { page, problems } = await start(browser);
  const [today, tomorrow] = [await dayTitle(page), await dayTitle(page, 1)];
  const field = page.getByRole('form', { name: '日付' });
  await openNote(page, '予定');
  await body(page).click();

  await page.keyboard.type('/ひづけ');
  await page.keyboard.press('Enter');
  await expect(field.getByRole('button', { name: /^今日/ })).toBeFocused();
  await expectAccessible(page);
  await field.getByRole('button', { name: /^明日/ }).click();
  await expect(field).toHaveCount(0);
  // 続けて書ける。
  await page.keyboard.type('に出発');
  await expect.poll(() => stored('予定')).toBe(`[[${tomorrow}]]に出発`);

  await page.keyboard.press('Enter');
  await page.keyboard.type('/日付');
  await page.keyboard.press('Enter');
  await field.getByLabel('ほかの日').fill('2030-02-03');
  await field.getByRole('button', { name: '追加' }).click();
  await page.keyboard.press('Enter');
  await page.keyboard.type('/きょう');
  await expect(menu(page).getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[[明日');
  await expect(
    page.getByRole('listbox', { name: 'リンク先の候補' }).getByRole('option').first(),
  ).toContainText(tomorrow);
  await page.keyboard.press('Enter');
  const written = ['に出発', '', '', ''].map(
    (rest, n) => `[[${[tomorrow, '2030年2月3日', today, tomorrow][n]}]]${rest}`,
  );
  await expect.poll(() => stored('予定')).toBe(written.join('\n'));

  // Escapeで閉じると、何も入らず、書いていた場所に戻る。
  await page.keyboard.press('Enter');
  await page.keyboard.type('/日付');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await page.keyboard.type('おわり');
  await expect.poll(() => stored('予定')).toBe([...written, 'おわり'].join('\n'));
  // 日付のノートは、まだなくても、書き間違いのようには見せない。
  await expect(page.locator('.text .missing')).toHaveCount(0);
  expect(problems).toEqual([]);
});
