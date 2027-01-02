import { expect, type Page, test } from '@playwright/test';
import {
  body,
  expectAccessible,
  invite,
  lines,
  openNote,
  query,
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

const panel = (page: Page) => page.getByRole('dialog', { name: 'AIで直す' });
const press = (page: Page, name: string) => panel(page).getByRole('button', { name }).click();
const kept = async () => (await query('select run_id from rewrites')).length;

/** 前の行の終わりから、上の行をまとめて選び、AIで直す欄を開く。 */
async function openPanel(page: Page, rows: number): Promise<void> {
  for (let row = 1; row < rows; row++) await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('Shift+Home');
  await page
    .getByRole('toolbar', { name: '選択した文字' })
    .getByRole('button', { name: 'AIで直す' })
    .click();
  await expect(panel(page)).toBeVisible();
}

async function writeMemo(page: Page): Promise<void> {
  await openNote(page, 'メモ');
  await body(page).click();
  await page.keyboard.type('今日の予定');
  await page.keyboard.press('Enter');
  await page.keyboard.type('- 本を読む');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[[宮沢賢治]]を調べる');
}

test('選んだ文章の変更案を見てから、置き換える。1回で元に戻せる', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await writeMemo(page);
  await openPanel(page, 2);
  await expect(panel(page).getByRole('button', { name: 'わかりやすく書き直す' })).toBeFocused();
  await expectAccessible(page);
  await press(page, 'わかりやすく書き直す');
  await expect(panel(page).getByRole('status')).toHaveText(/AIに依頼しています|AIが書いています/);
  await expect(panel(page).getByRole('status')).toHaveText(/AIの変更案です/);
  await expect(panel(page).locator('.markdown > p')).toHaveText([
    '本を読む（書き直し）',
    '宮沢賢治を調べる（書き直し）',
  ]);
  await expectAccessible(page);
  // 選ぶまでは、本文は変わらない。
  await expect(lines(page)).toHaveText(['今日の予定', '本を読む', /宮沢賢治.*を調べる$/]);

  await press(page, '置き換える');
  await expect(panel(page)).toHaveCount(0);
  await expect(lines(page)).toHaveText([
    '今日の予定',
    '本を読む（書き直し）',
    /宮沢賢治.*を調べる（書き直し）$/,
  ]);
  await expect(body(page)).toBeFocused();
  await expect
    .poll(() => stored('メモ'))
    .toBe('今日の予定\n- 本を読む（書き直し）\n- [[宮沢賢治]]を調べる（書き直し）');
  await expect.poll(kept).toBe(0);

  await page.keyboard.press('ControlOrMeta+z');
  await expect(lines(page)).toHaveText(['今日の予定', '本を読む', /宮沢賢治.*を調べる$/]);
  expect(problems).toEqual([]);
});

test('翻訳を下に入れても、もとの文章は残る。やめれば、何も変わらない', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, 'メモ');
  await body(page).click();
  await page.keyboard.type('良い本です');
  await openPanel(page, 1);
  await press(page, '英語に翻訳する');
  await press(page, '下に挿入');
  await expect(lines(page)).toHaveText(['良い本です', '良い本です（English）']);

  await openPanel(page, 1);
  await panel(page).getByLabel('変更内容を入力').fill('敬語にする');
  await page.keyboard.press('Enter');
  await expect(panel(page)).toContainText('（敬語にする）');
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);
  await expect(lines(page)).toHaveText(['良い本です', '良い本です（English）']);
  await expect.poll(kept).toBe(0);

  // 失敗しても、同じ頼みをやり直せる。
  await openPanel(page, 1);
  await panel(page).getByLabel('変更内容を入力').fill('失敗');
  await press(page, '依頼');
  await expect(panel(page).getByRole('alert')).toContainText('混み合っているため');
  await press(page, '再試行');
  await expect(panel(page).getByRole('alert')).toContainText('混み合っているため');
  await press(page, '閉じる');
  expect(problems).toEqual([]);
});

test('行の途中だけを、キーボードで頼んで直す', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, 'メモ');
  await body(page).click();
  await page.keyboard.type('とても良い本です');
  for (let n = 0; n < 5; n++) await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('ControlOrMeta+j');
  await page.keyboard.press('Enter');
  await press(page, '置き換える');
  await expect(lines(page)).toHaveText(['とても良い本です（書き直し）']);
  await page.keyboard.type('。');
  await expect(lines(page)).toHaveText(['とても良い本です（書き直し）。']);
  expect(problems).toEqual([]);
});

test('待っている間に、ほかの人が直していたら、置き換えない', async ({ browser }) => {
  const host = await start(browser);
  const guest = await invite(browser, host.page);
  await openNote(host.page, 'メモ');
  await body(host.page).click();
  await host.page.keyboard.type('良い本です');
  await expect.poll(() => stored('メモ')).toBe('良い本です');
  await openNote(guest.page, 'メモ');
  await openPanel(host.page, 1);
  await press(host.page, '短くまとめる');
  await expect(panel(host.page)).toContainText('（要約）');

  await body(guest.page).click();
  await guest.page.keyboard.press('End');
  await guest.page.keyboard.type('ね');
  await expect(panel(host.page).getByRole('alert')).toContainText('置き換えられません');
  await expect(panel(host.page).getByRole('button', { name: '置き換える' })).toBeDisabled();
  await press(host.page, '下に挿入');
  await expect(lines(guest.page)).toHaveText(['良い本ですね', '良い本です（要約）']);
  expect([...host.problems, ...guest.problems]).toEqual([]);
});
