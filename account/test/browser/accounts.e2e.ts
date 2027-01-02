import { expect, type Page, test } from '@playwright/test';
import {
  body,
  invite,
  openNote,
  query,
  resetDatabase,
  type Sync,
  signIn,
  start,
  startSync,
} from '../../../app/test/browser/tools.ts';

let sync: Sync;
test.beforeAll(async () => {
  sync = await startSync();
});
test.afterAll(() => sync.stop());
test.beforeEach(resetDatabase);

/** 同じブラウザのほかのタブで、別の人に入れ替わる。 */
async function switchTo(tab: Page, email: string): Promise<void> {
  await tab.goto('/account');
  await tab.getByRole('button', { name: 'ログアウト', exact: true }).click();
  await signIn(tab, email);
  await expect(tab.getByRole('heading', { level: 1 })).toHaveText('アカウント');
  await tab.getByRole('link', { name: 'Brainoid Notesを開く' }).click();
  await expect(tab.getByRole('heading', { level: 1 })).toHaveText('プロジェクト');
}

test('ほかのタブで別の人に入れ替わったら、前の人が頼んでいたことを、その人の名前で続けない', async ({
  browser,
}) => {
  const alice = await start(browser);
  await invite(browser, alice.page);
  const { page, context } = alice;

  // 混み合っていて、少し待ってから、自分で送り直すところ。
  let sent = 0;
  await page.route('**/api/projects/notes/import', async (route) => {
    sent++;
    if (sent > 1) return route.continue();
    await route.fulfill({
      status: 429,
      headers: { 'Retry-After': '4' },
      json: { error: { code: 'too_many_requests', message: '待ってください' } },
    });
  });
  await page.goto('/projects/notes/settings');
  await page.getByLabel('ファイルを選択して取り込む').setInputFiles({
    name: '前の人のメモ.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('前の人だけのもの'),
  });
  await page.getByRole('button', { name: '1件のノートを取り込む' }).click();
  await expect.poll(() => sent).toBe(1);

  const other = await context.newPage();
  const reopened = page.waitForEvent('load');
  await switchTo(other, 'bob@example.com');
  // 前の人の画面は残さず、次の人の画面として開き直す。
  await reopened;
  await page.getByRole('link', { name: 'アカウント' }).click();
  await expect(page.getByText('bob@example.com').first()).toBeVisible();
  await page.waitForTimeout(5_000);
  expect(sent).toBe(1);
  expect(await query('select title from notes')).toEqual([]);
});

test('読み取れない場所を送ってくる人がいても、ほかの人のカーソルは見える', async ({ browser }) => {
  const alice = await start(browser);
  const bob = await invite(browser, alice.page);
  await alice.page.routeWebSocket(/\/sync$/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) => {
      socket.send(message);
      if (typeof message !== 'string' || JSON.parse(message).type !== 'synced') return;
      const user = { id: 'someone', name: 'someone', photoUrl: null };
      const cursor = { anchor: null, focus: null };
      socket.send(JSON.stringify({ type: 'presence', sessionId: 'broken', user, cursor }));
    });
  });
  await openNote(alice.page, '会議');
  await body(alice.page).click();
  await alice.page.keyboard.type('はじめに');
  await openNote(bob.page, '会議');
  await body(bob.page).click();
  await bob.page.keyboard.type('つづき');
  await expect(alice.page.locator('.caret')).toHaveText('bob');
  expect([...alice.problems, ...bob.problems]).toEqual([]);
});
