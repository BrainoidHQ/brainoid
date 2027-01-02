import { expect, type Page, test } from '@playwright/test';
import {
  body,
  expectAccessible,
  lines,
  openAs,
  openNote,
  register,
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

const bar = (page: Page) => page.getByRole('toolbar', { name: '選択した文字' });
const press = (page: Page, name: string) => bar(page).getByRole('button', { name }).click();
const menu = (page: Page) => page.getByRole('listbox', { name: '挿入するもの' });

test('文字を選ぶとボタンが出て、書式と行の形を変えられる', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '書式');
  await body(page).click();
  await page.keyboard.type('とても大事な話');
  await page.keyboard.press('Enter');
  await page.keyboard.type('次の行');
  await expect(bar(page)).toHaveCount(0);

  // マウスでなぞっている間は出さず、離したら出す。
  const box = await lines(page).first().boundingBox();
  if (!box) throw new Error('行が見えません');
  const y = box.y + box.height / 2;
  const left = await lines(page)
    .first()
    .evaluate((line) => {
      const range = document.createRange();
      range.selectNodeContents(line);
      return range.getBoundingClientRect().left;
    });
  await page.mouse.move(left + 1, y);
  await page.mouse.down();
  await page.mouse.move(left + 48, y, { steps: 5 });
  await expect(bar(page)).toHaveCount(0);
  await page.mouse.up();
  await expect(bar(page)).toBeVisible();
  await expectAccessible(page);

  await press(page, '太字');
  await expect(bar(page).getByRole('button', { name: '太字' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await press(page, '斜体');
  await press(page, '引用');
  await expect.poll(() => stored('書式')).toBe('> ***とても***大事な話\n次の行');
  // 1つずつ元に戻せる。
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await expect.poll(() => stored('書式')).toBe('**とても**大事な話\n次の行');
  await press(page, '太字');
  await press(page, 'リンク');
  await expect(page.locator('.ref-note')).toHaveText('[[とても]]');
  await expect(bar(page)).toHaveCount(0);

  // 選んだまま本文から出たら、消える。
  await page.keyboard.press('Control+a');
  await expect(bar(page)).toBeVisible();
  await press(page, '箇条書き');
  await expect.poll(() => stored('書式')).toBe('- [[とても]]大事な話\n- 次の行');
  await page.getByLabel('タイトル').focus();
  await expect(bar(page)).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('「/」の一覧から、行の形やリンクを入れる', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '一覧');
  await body(page).click();
  await page.keyboard.type('/');
  await expect(menu(page).getByRole('option').first()).toHaveText('箇条書き- とスペース');
  await expectAccessible(page);
  await page.keyboard.type('いんよう');
  await expect(menu(page).getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(menu(page)).toHaveCount(0);
  await page.keyboard.type('言葉');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');

  await page.keyboard.type('/midashi');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.keyboard.type('題');
  await page.keyboard.press('Enter');
  await page.keyboard.type('見て /りんく');
  await menu(page).getByRole('option').click();
  await expect(page.getByRole('listbox', { name: 'リンク先の候補' })).toBeVisible();
  await page.keyboard.type('先]] 1/2');
  await expect(menu(page)).toHaveCount(0);

  // Escapeで閉じたら、Enterはただの改行に戻る。
  await page.keyboard.press('Enter');
  await page.keyboard.type('/');
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  await page.keyboard.press('Enter');
  await page.keyboard.type('> 引用');
  await expect.poll(() => stored('一覧')).toBe('> 言葉\n## 題\n見て [[先]] 1/2\n/\n> 引用');
  expect(problems).toEqual([]);
});

test('空の行の「＋」からも、同じ一覧が開く', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '案内');
  const add = page.getByRole('button', { name: '見出しや表などを挿入' });
  await expect(page.getByText('入力するか、「/」で見出しや表を追加')).toBeVisible();
  await expectAccessible(page);
  await add.click();
  await expect(menu(page)).toBeVisible();
  await menu(page)
    .getByRole('option', { name: /大見出し/ })
    .click();
  await page.keyboard.type('題');
  await expect(add).toHaveCount(0);
  await expect.poll(() => stored('案内')).toBe('# 題');
  expect(problems).toEqual([]);
});

test('最初のプロジェクトに、書き換えて試せる使い方のノートがある', async ({ browser }) => {
  const { page, problems } = await openAs(browser);
  await page.goto('/');
  await register(page, 'alice@example.com');
  await page.getByLabel('新しいプロジェクトの名前').fill('Notes');
  await page.keyboard.press('Enter');
  await page.getByRole('link', { name: /はじめに/ }).click();
  await expect(page.locator('.text h2').first()).toHaveText('まずは書いてみる');
  await expectAccessible(page);
  await page.locator('.text > p:not(:has(span))').first().click();
  await page.keyboard.type('/');
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Backspace');
  await page.getByRole('link', { name: '最初のメモ' }).click();
  await expect(page.getByLabel('タイトル')).toHaveValue('最初のメモ');
  expect(problems).toEqual([]);
});
