import { expect, type Page, test } from '@playwright/test';
import {
  body,
  expectAccessible,
  invite,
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

const field = (page: Page) => page.getByRole('textbox', { name: '質問' });
const answers = (page: Page) => page.locator('.answer');

test('ノートを開かずに聞き、読んだノートへ移り、続きを聞く', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '宮沢賢治');
  await body(page).click();
  await page.keyboard.type('岩手の人');
  await expect.poll(() => stored('宮沢賢治')).toBe('岩手の人');

  await page.goto('/projects/notes');
  await page.getByRole('link', { name: 'AIに聞く' }).click();
  await expect(field(page)).toBeFocused();
  await expectAccessible(page);
  await page.keyboard.type('宮沢賢治は');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('どんな人？');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/projects\/notes\/chat\/[0-9a-f-]{36}$/);
  await expect(page.locator('.question')).toHaveText('宮沢賢治は\nどんな人？');
  await expect(answers(page).getByRole('status')).toBeVisible();
  await expect(answers(page)).toContainText('以上です。');
  await expect(answers(page).getByRole('status')).toHaveCount(0);
  await expect(answers(page).locator('footer')).toContainText('読んだノート：宮沢賢治');
  await expectAccessible(page);

  await answers(page).getByRole('button', { name: 'コピー' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('- [[宮沢賢治]]');

  // 答えの中のリンクからノートを開き、戻ってきて続ける。
  await answers(page).locator('.markdown').getByRole('link', { name: '宮沢賢治' }).click();
  await expect(body(page)).toContainText('岩手の人');
  await page.goBack();
  await expect(answers(page)).toContainText('以上です。');
  await field(page).fill('ほかには？');
  await page.keyboard.press('Enter');
  await expect(answers(page)).toHaveCount(2);
  await expect(answers(page).nth(1)).toContainText('この会話での質問は、2つ目です。');
  await expect(field(page)).toHaveValue('');
  expect(problems).toEqual([]);
});

test('途中で止める、うまくいかない、会話を移る、消す', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await page.goto('/projects/notes/chat');
  await field(page).fill('長く話して');
  await page.keyboard.press('Enter');
  await expect(answers(page)).toContainText('5行目');
  await page.getByRole('button', { name: '停止' }).click();
  await expect(answers(page)).toContainText('途中で停止した回答です');
  await expect(answers(page)).not.toContainText('以上です。');

  await page.getByRole('link', { name: '新しい会話' }).click();
  await expect(answers(page)).toHaveCount(0);
  await field(page).fill('失敗して');
  await page.keyboard.press('Enter');
  await expect(answers(page).getByRole('alert')).toContainText('混み合っているため');

  const others = page.getByRole('complementary', { name: '前の会話' });
  await expect(others.getByRole('listitem')).toHaveText(['長く話して']);
  await others.getByRole('link', { name: '長く話して' }).click();
  await expect(answers(page)).toContainText('途中で停止した回答です');
  await expect(others.getByRole('listitem')).toHaveText(['失敗して']);

  await page.getByRole('button', { name: 'この会話を削除' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '削除', exact: true }).click();
  await expect(page).toHaveURL(/\/projects\/notes\/chat$/);
  await expect(others.getByRole('listitem')).toHaveText(['失敗して']);
  expect(await query('select question from chat_turns')).toEqual([{ question: '失敗して' }]);
  expect(problems).toEqual([]);
});

test('会話は、ほかの参加者には見えない。AIを切ると、入口も消える', async ({ browser }) => {
  const host = await start(browser);
  const guest = await invite(browser, host.page);
  await host.page.goto('/projects/notes/chat');
  await field(host.page).fill('ひみつの相談');
  await host.page.keyboard.press('Enter');
  await expect(answers(host.page)).toContainText('以上です。');

  await guest.page.goto(new URL(host.page.url()).pathname);
  await expect(guest.page.getByRole('alert')).toContainText('この会話は見つかりません');
  await expect(guest.page.getByText('ひみつの相談')).toHaveCount(0);
  await guest.page.goto('/projects/notes/chat');
  await expect(field(guest.page)).toBeVisible();
  await expect(guest.page.getByRole('listitem')).toHaveCount(0);

  await host.page.goto('/projects/notes/settings');
  await host.page.getByRole('button', { name: 'AIを無効にする' }).click();
  await expect(host.page.getByRole('link', { name: 'AIに聞く' })).toHaveCount(0);
  await host.page.goto('/projects/notes/chat');
  await expect(host.page.getByText('AIを使わない設定になっています')).toBeVisible();
  await expect(field(host.page)).toHaveCount(0);
  // 前の会話は、読むことも、消すこともできる。
  await host.page.getByRole('link', { name: 'ひみつの相談' }).click();
  await expect(answers(host.page)).toContainText('以上です。');
  expect([...host.problems, ...guest.problems]).toEqual([]);
});
