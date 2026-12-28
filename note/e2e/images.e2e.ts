import { expect, type Page, test } from '@playwright/test';
import {
  body,
  expectAccessible,
  lines,
  openPage,
  resetDatabase,
  type Sync,
  start,
  startSync,
  stored,
} from './tools.ts';

let sync: Sync | null = null;
test.beforeEach(async () => {
  await resetDatabase();
  sync = await startSync();
});
test.afterEach(async () => {
  await sync?.stop();
  sync = null;
});

const HOST = 'https://img.example';
const PICTURE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="180"><rect width="120" height="180" fill="#37607f"/></svg>';

/** 外の画像の置き場所の代わり。読まれたURLを返す。missingを含むURLには、画像がない。 */
async function serveImages(page: Page): Promise<string[]> {
  const asked: string[] = [];
  await page.route(`${HOST}/**`, (route) => {
    const url = route.request().url();
    asked.push(url);
    return url.includes('missing')
      ? route.fulfill({ status: 404 })
      : route.fulfill({ contentType: 'image/svg+xml', body: PICTURE });
  });
  return asked;
}
async function paste(page: Page, text: string): Promise<void> {
  await page.evaluate((copied) => navigator.clipboard.writeText(copied), text);
  await page.keyboard.press('Control+v');
}
const figures = (page: Page) => body(page).locator('.ref-image img');
const options = (page: Page) => page.getByRole('listbox').getByRole('option');

test('画像のURLを貼ると画像になり、「/」の一覧からも入れられる', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await serveImages(page);
  await openPage(page, '図');
  await body(page).click();
  await paste(page, `${HOST}/a.png`);
  await expect(figures(page)).toHaveCount(1);
  await expect(figures(page)).toBeVisible();
  // 画像の下の行から、すぐに続きを書ける。
  await page.keyboard.type('続き');
  await expect.poll(() => stored('図')).toBe(`![](${HOST}/a.png)\n続き`);

  // 元に戻すと、まず貼ったURLに戻る。リンクのままにしたいときに使う。
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await paste(page, `${HOST}/b.png`);
  await expect(figures(page)).toHaveCount(1);
  await page.keyboard.press('Control+z');
  await expect(figures(page)).toHaveCount(0);
  await expect(lines(page)).toHaveText([`${HOST}/b.png`]);

  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await page.keyboard.type('/がぞう');
  await expect(options(page)).toHaveText(['画像URLを貼り付け']);
  await page.keyboard.press('Enter');
  const url = page.getByLabel('画像のURL');
  await expect(url).toBeFocused();
  await expectAccessible(page);
  await page.keyboard.type('表紙');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toHaveText('「https://」で始まるURLを入力してください');
  // 画像と分からないURLでも、ここに入れれば画像になる。
  await url.fill(`${HOST}/cover?id=1`);
  await page.keyboard.press('Enter');
  await expect(url).toHaveCount(0);
  await expect(figures(page)).toBeVisible();
  await expect(body(page)).toBeFocused();
  await page.keyboard.type('の表紙');
  await expect.poll(() => stored('図')).toBe(`![](${HOST}/cover?id=1)\nの表紙`);

  // 読めない画像は、何もないように見せずに、そう伝える。
  await page.keyboard.press('Enter');
  await paste(page, `${HOST}/missing.png`);
  await expect(body(page).getByText('画像を表示できません')).toBeVisible();
  await expectAccessible(page);
  expect(problems).toEqual([]);
});
