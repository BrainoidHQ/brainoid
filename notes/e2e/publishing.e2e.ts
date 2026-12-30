import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import {
  body,
  expectAccessible,
  invite,
  openAs,
  openPage,
  query,
  resetDatabase,
  type Sync,
  start,
  startSync,
  stored,
} from './tools.ts';

let sync: Sync;
test.beforeAll(async () => {
  sync = await startSync();
});
test.afterAll(() => sync.stop());
test.beforeEach(resetDatabase);

const IMAGE = 'https://img.example/sky.png';

async function write(page: Page, title: string, lines: string[], until: string) {
  await openPage(page, title);
  await body(page).click();
  for (const line of lines) {
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
  }
  await expect.poll(() => stored(title)).toContain(until);
}

async function openPublication(page: Page) {
  await page.getByLabel('ページの操作').click();
  await page.getByRole('button', { name: '一般公開', exact: true }).click();
  return page.getByRole('dialog');
}
/** 画面から公開して、URLを受け取る。 */
async function publish(page: Page): Promise<string> {
  const dialog = await openPublication(page);
  await dialog.getByRole('button', { name: '公開する' }).click();
  const url = await dialog.getByLabel('公開のURL').inputValue();
  await dialog.getByRole('button', { name: '閉じる' }).click();
  await expect(page.getByRole('button', { name: '公開中' })).toBeVisible();
  return url;
}

/** 画像は、外に読みに行かない。 */
const serveImage = (context: BrowserContext) =>
  context.route(IMAGE, (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#7ab"/></svg>',
    }),
  );

test('所有者が公開したページを、ログインしていない人が読める。やめると読めなくなる', async ({
  browser,
}) => {
  const { context, page, problems } = await start(browser);
  await serveImage(context);
  await write(page, '行き方', ['駅から歩いて5分'], '5分');
  await write(page, '名簿', ['ないしょ'], 'ないしょ');
  await write(
    page,
    '夏のお知らせ',
    ['[[行き方]]と[[名簿]]を見てください', '@alice が書きました', `![](${IMAGE})`],
    'img.example',
  );
  const dialog = await openPublication(page);
  await expect(dialog).toContainText('ログインしなくても読めるようになります');
  await expectAccessible(page);
  await dialog.getByRole('button', { name: '公開する' }).click();
  const url = await dialog.getByLabel('公開のURL').inputValue();
  expect(new URL(url).pathname).toMatch(/^\/p\/[\w-]{22}$/);
  await expect(dialog.getByLabel('公開のURL')).toBeFocused();
  await dialog.getByRole('button', { name: 'コピー' }).click();
  await expect(dialog.getByRole('button', { name: 'コピーしました' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
  await expectAccessible(page);
  await dialog.getByRole('button', { name: '閉じる' }).click();

  // ログインしていない人のブラウザ。
  const stranger = await openAs(browser);
  await serveImage(stranger.context);
  await stranger.page.goto(url);
  const article = stranger.page.getByRole('article');
  await expect(article.getByRole('heading', { name: '夏のお知らせ' })).toBeVisible();
  await expect(article).toContainText('行き方と名簿を見てください');
  await expect(article).toContainText('@メンバー が書きました');
  await expect(article.locator('img')).toHaveAttribute('src', IMAGE);
  // 行き先は、どちらもまだ公開していない。
  await expect(article.getByRole('link', { name: /行き方|名簿/ })).toHaveCount(0);
  // 製品の名前にも「Notes」が入っているので、除いてから、プロジェクトの名前が漏れていないかを見る。
  const seen = (await stranger.page.content()).replaceAll('Brainoid Notes', '');
  expect(seen).not.toMatch(/alice|Notes|ないしょ/);
  await expect(stranger.page.locator('[contenteditable], textarea, input')).toHaveCount(0);
  await expectAccessible(stranger.page);

  // リンクの行き先も公開すると、押せるようになる。
  await openPage(page, '行き方');
  await publish(page);
  await stranger.page.reload();
  await article.getByRole('link', { name: '行き方' }).click();
  await expect(article).toContainText('駅から歩いて5分');
  await stranger.page.goBack();

  // 書き足した分も、読み直せば見える。
  await openPage(page, '夏のお知らせ');
  await body(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('雨なら中止');
  await expect.poll(() => stored('夏のお知らせ')).toContain('雨なら中止');
  await stranger.page.reload();
  await expect(article).toContainText('雨なら中止');

  await page.getByRole('button', { name: '公開中' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '公開をやめる' }).click();
  await expect(page.getByRole('button', { name: '公開中' })).toHaveCount(0);
  await stranger.page.reload();
  await expect(stranger.page.getByRole('heading', { name: 'ページを開けません' })).toBeVisible();
  await expectAccessible(stranger.page);
  expect([...problems, ...stranger.problems]).toEqual([]);
});

test('参加者は公開中だとわかるが、切り替えられない。所有者は設定からまとめてやめられる', async ({
  browser,
}) => {
  const host = await start(browser);
  const guest = await invite(browser, host.page);
  await write(host.page, 'お知らせ', ['はじめまして'], 'はじめまして');
  await openPage(guest.page, 'お知らせ');
  const url = await publish(host.page);

  // 開いたままの画面にも、すぐに出る。
  await guest.page.getByRole('button', { name: '公開中' }).click();
  const dialog = guest.page.getByRole('dialog');
  await expect(dialog.getByLabel('公開のURL')).toHaveValue(url);
  await expect(dialog.getByRole('button', { name: '公開をやめる' })).toHaveCount(0);
  await dialog.getByRole('button', { name: '閉じる' }).click();
  await guest.page.getByLabel('ページの操作').click();
  await expect(guest.page.getByRole('button', { name: '履歴' })).toBeVisible();
  await expect(guest.page.getByRole('button', { name: '一般公開', exact: true })).toHaveCount(0);

  await guest.page.goto('/projects/notes/settings');
  await expect(guest.page.getByRole('heading', { name: '一般公開しているページ' })).toBeVisible();
  await expect(guest.page.getByRole('button', { name: /公開をやめる/ })).toHaveCount(0);

  await host.page.goto('/projects/notes/settings');
  await expect(host.page.getByRole('link', { name: 'お知らせ' })).toBeVisible();
  await expectAccessible(host.page);
  await host.page.getByRole('button', { name: '「お知らせ」の公開をやめる' }).click();
  await expect(host.page.getByRole('heading', { name: '一般公開しているページ' })).toHaveCount(0);
  expect(await query('select 1 from pages where published_at is not null')).toEqual([]);
  expect([...host.problems, ...guest.problems]).toEqual([]);
});

test('運営する人が公開を止めると、所有者も公開し直せず、参加者に理由が見える', async ({
  browser,
}) => {
  // aliceは、所有者で、運営する人でもある。
  const host = await start(browser);
  const guest = await invite(browser, host.page);
  await write(host.page, '写真集', ['夏の写真'], '夏の写真');
  await openPage(guest.page, '写真集');
  const url = await publish(host.page);
  const stranger = await openAs(browser);
  await stranger.page.goto(url);
  await expect(stranger.page.getByRole('link', { name: 'support@example.com' })).toHaveAttribute(
    'href',
    /^mailto:support@example\.com\?.*%2Fp%2F/,
  );

  const { page } = host;
  await page.goto('/admin');
  await page.getByRole('link', { name: '公開ページを開く' }).click();
  const field = page.getByLabel('公開ページのURL');
  await field.fill('http://127.0.0.1/projects/notes/notes/写真集');
  await page.getByRole('button', { name: 'ページを確かめる' }).click();
  await expect(page.getByRole('alert')).toContainText('公開ページのURLではない');
  await field.fill(url);
  await page.getByRole('button', { name: 'ページを確かめる' }).click();
  await expect(page.getByRole('heading', { name: '「写真集」' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'alice@example.com' })).toBeVisible();
  await expectAccessible(page);
  await page
    .getByLabel('止める理由')
    .fill('写真を撮った人から、無断で載せていると知らせがありました');
  await page.getByRole('button', { name: '公開を止める' }).click();
  await expect(page.getByRole('status')).toContainText('公開し直せません');
  await expect(page.getByRole('heading', { name: '止めた記録' })).toBeVisible();
  await expectAccessible(page);

  await stranger.page.reload();
  await expect(stranger.page.getByRole('heading', { name: 'ページを開けません' })).toBeVisible();

  // 開いたままの参加者の画面にも、すぐに出る。
  await guest.page.getByRole('button', { name: '公開を止められています' }).click();
  await expect(guest.page.getByRole('dialog')).toContainText(
    '無断で載せていると知らせがありました',
  );
  await expectAccessible(guest.page);

  await page.goto('/projects/notes/settings');
  await expect(page.getByText('運営者が、一般公開を止めています。')).toBeVisible();
  await page.getByRole('link', { name: '写真集' }).click();
  const dialog = await openPublication(page);
  await expect(dialog).toContainText('運営者が止めています');
  await expect(dialog.getByRole('button')).toHaveText(['閉じる']);

  await page.goto('/admin/publications');
  await page.getByRole('button', { name: /公開してよいことにする/ }).click();
  await expect(page.getByText('公開してよいことにしました')).toBeVisible();
  await stranger.page.reload();
  await expect(stranger.page.getByRole('heading', { name: 'ページを開けません' })).toBeVisible();
  await openPage(page, '写真集');
  expect(await publish(page)).toBe(url);
  await stranger.page.reload();
  await expect(stranger.page.getByRole('article')).toContainText('夏の写真');
  expect([...host.problems, ...guest.problems, ...stranger.problems]).toEqual([]);
});
