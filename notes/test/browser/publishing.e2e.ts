import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import {
  body,
  entrance,
  expectAccessible,
  invite,
  openAs,
  openNote,
  query,
  resetDatabase,
  type Sync,
  signIn,
  start,
  startSync,
  stored,
} from '../../../app/test/browser/tools.ts';
import { ADMIN_URL } from '../../../app/test/playwright.config.ts';

let sync: Sync;
test.beforeAll(async () => {
  sync = await startSync();
});
test.afterAll(() => sync.stop());
test.beforeEach(resetDatabase);

const IMAGE = 'https://img.example/sky.png';

async function write(page: Page, title: string, lines: string[], until: string) {
  await openNote(page, title);
  await body(page).click();
  for (const line of lines) {
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
  }
  await expect.poll(() => stored(title)).toContain(until);
}

async function openPublication(page: Page) {
  await page.getByLabel('ノートの操作').click();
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

/** 公開していないものを開いた、ログインしていない人の画面。 */
async function expectClosed(page: Page) {
  await expect(page.getByText('このノートは公開されていません。')).toBeVisible();
  await expect(entrance(page)).toBeVisible();
}

test('所有者が公開したノートを、ログインしていない人が同じURLで読める。やめると読めなくなる', async ({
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
  const here = page.url();
  const stranger = await openAs(browser);
  await serveImage(stranger.context);
  await stranger.page.goto(here);
  await expectClosed(stranger.page);
  await expectAccessible(stranger.page);

  const dialog = await openPublication(page);
  await expect(dialog).toContainText(
    'プロジェクト名「Notes」と、公開中のノートの一覧も表示されます',
  );
  await expectAccessible(page);
  await dialog.getByRole('button', { name: '公開する' }).click();
  const url = await dialog.getByLabel('公開のURL').inputValue();
  expect(url).toBe(here);
  await expect(dialog.getByLabel('公開のURL')).toBeFocused();
  await dialog.getByRole('button', { name: 'コピー' }).click();
  await expect(dialog.getByRole('button', { name: 'コピーしました' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
  await expectAccessible(page);
  await dialog.getByRole('button', { name: '閉じる' }).click();

  await stranger.page.reload();
  const article = stranger.page.getByRole('article');
  await expect(article.getByRole('heading', { name: '夏のお知らせ' })).toBeVisible();
  await expect(article).toContainText('行き方と名簿を見てください');
  await expect(article).toContainText('@メンバー が書きました');
  await expect(article.locator('img')).toHaveAttribute('src', IMAGE);
  // 行き先は、どちらもまだ公開していない。
  await expect(article.getByRole('link', { name: /行き方|名簿/ })).toHaveCount(0);
  expect(await stranger.page.content()).not.toMatch(/alice|ないしょ/);
  await expect(stranger.page.locator('[contenteditable], textarea, input')).toHaveCount(0);
  await expectAccessible(stranger.page);

  // リンクの行き先も公開すると、押せるようになる。
  await openNote(page, '行き方');
  await publish(page);
  await stranger.page.reload();
  await article.getByRole('link', { name: '行き方' }).click();
  await expect(article).toContainText('駅から歩いて5分');
  await expect(stranger.page).toHaveURL(page.url());
  await stranger.page.goBack();

  // 書き足した分も、読み直せば見える。
  await openNote(page, '夏のお知らせ');
  await body(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('雨なら中止');
  await expect.poll(() => stored('夏のお知らせ')).toContain('雨なら中止');
  await stranger.page.reload();
  await expect(article).toContainText('雨なら中止');

  await page.getByRole('button', { name: '公開中' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '公開を終了' }).click();
  await expect(page.getByRole('button', { name: '公開中' })).toHaveCount(0);
  await stranger.page.reload();
  await expectClosed(stranger.page);
  expect([...problems, ...stranger.problems]).toEqual([]);
});

test('プロジェクトのURLを開くと、参加していない人には、公開中のノートだけが並ぶ', async ({
  browser,
}) => {
  // 人とページをいくつも行き来するので、時間がかかる。
  test.setTimeout(60_000);
  const { context, page, problems } = await start(browser);
  await serveImage(context);
  await write(page, '名簿', ['ないしょ'], 'ないしょ');
  await write(page, '行き方', ['@alice に聞いてください'], '聞いて');
  await write(page, '夏の写真', [`![](${IMAGE})`], 'img.example');
  const { page: visitor, problems: visitorProblems, context: outside } = await openAs(browser);
  await serveImage(outside);
  await visitor.goto('/projects/notes');
  await expectClosed(visitor);
  // ないプロジェクトも、ないノートも、同じ画面になる。
  const closed = await visitor.locator('body').innerText();
  for (const path of [
    '/projects/no-such',
    '/projects/notes/notes/名簿',
    '/projects/notes/notes/ない',
  ]) {
    await visitor.goto(path);
    await expectClosed(visitor);
    expect(await visitor.locator('body').innerText()).toBe(closed);
  }

  await publish(page);
  await openNote(page, '行き方');
  await publish(page);
  // 参加者の一覧では、公開しているものに印が付く。
  await page.goto('/projects/notes');
  await expect(page.locator('.card').filter({ hasText: '公開中' })).toHaveCount(2);
  await expect(page.locator('.card')).toHaveCount(3);

  await visitor.goto('/projects/notes');
  await expect(visitor.getByRole('heading', { name: 'Notes', exact: true })).toBeVisible();
  await expect(visitor.locator('.card-title')).toHaveText(['行き方', '夏の写真']);
  await expect(visitor.getByText('@メンバー に聞いてください')).toBeVisible();
  await expect(visitor.locator('.card img')).toHaveAttribute('src', IMAGE);
  await expect(visitor.getByRole('searchbox')).toHaveCount(0);
  await expectAccessible(visitor);
  await visitor.getByRole('link', { name: '行き方' }).click();
  await expect(visitor.getByRole('article')).toContainText('に聞いてください');
  await visitor.getByRole('link', { name: 'Notes', exact: true }).click();
  await expect(visitor.locator('.card')).toHaveCount(2);

  // 使っていない人がログインしても読める。招待のことは、ログインを選んだときだけ伝える。
  await visitor.getByRole('link', { name: 'ログイン' }).click();
  await expect(visitor.getByLabel('開発用のメールアドレス')).toBeVisible();
  await visitor.goBack();
  await expect(visitor.locator('.card')).toHaveCount(2);
  await visitor.goForward();
  await expect(visitor.getByLabel('開発用のメールアドレス')).toBeVisible();
  await signIn(visitor, 'stranger@example.com');
  await expect(visitor.getByRole('heading', { name: '招待が必要です' })).toBeVisible();
  await visitor.goto('/projects/notes/notes/行き方');
  await expect(visitor.getByRole('article')).toContainText('に聞いてください');
  await visitor.goto('/projects/notes/notes/名簿');
  await expect(visitor.getByRole('heading', { name: '招待が必要です' })).toBeVisible();

  // 使っている人も、参加していなければ、読むだけ。
  await query(`
    with bob as (insert into projects (id, name, slug) values (gen_random_uuid(), 'Bob', 'bobs') returning id)
    insert into project_slugs (slug, project_id) select 'bobs', id from bob`);
  await query(
    "delete from project_members where project_id = (select id from projects where slug = 'notes')",
  );
  await page.goto('/projects/notes/notes/行き方');
  await expect(page.getByRole('article')).toContainText('に聞いてください');
  await expect(page.getByRole('link', { name: 'アカウント' })).toBeVisible();
  await expectAccessible(page);
  await page.goto('/projects/notes/notes/名簿');
  await expect(page.getByRole('alert')).toContainText('プロジェクトが見つかりません');
  await page.goto('/projects/bobs');
  await expect(page.getByRole('alert')).toContainText('プロジェクトが見つかりません');
  expect([...problems, ...visitorProblems]).toEqual([]);
});

test('参加者も、ほかの人からの見え方を確かめられる。名前を変えても、配ったURLで読める', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  await write(page, '行き方', ['駅から歩いて5分'], '5分');
  const url = await publish(page);
  await write(page, '下書き', ['まだ'], 'まだ');
  await write(page, 'お知らせ', ['[[行き方]]と[[下書き]]'], '下書き');
  await publish(page);

  await page.getByRole('button', { name: '公開中' }).click();
  const popup = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'ほかの人にどう見えるかを確認' }).click();
  const preview = await popup;
  const article = preview.getByRole('article');
  await expect(article).toContainText('行き方と下書き');
  await expect(preview.getByText('参加していない人に表示される画面です。')).toBeVisible();
  await expect(article.getByRole('link')).toHaveText(['行き方']);
  await expectAccessible(preview);
  // リンクをたどっても、書く画面には移らない。
  await article.getByRole('link', { name: '行き方' }).click();
  await expect(article).toContainText('駅から歩いて5分');
  await preview.getByRole('link', { name: 'Notes', exact: true }).click();
  await expect(preview.locator('.card-title')).toHaveText(['お知らせ', '行き方']);
  await preview.getByRole('link', { name: '通常の画面に戻る' }).click();
  await expect(preview.locator('.card')).toHaveCount(3);

  await openNote(page, '行き方');
  const title = page.getByRole('textbox', { name: 'タイトル' });
  await title.fill('会場への行き方');
  await title.press('Enter');
  await expect(page).toHaveURL(`/projects/notes/notes/${encodeURIComponent('会場への行き方')}`);
  const stranger = await openAs(browser);
  await stranger.page.goto(url);
  await expect(stranger.page.getByRole('heading', { name: '会場への行き方' })).toBeVisible();
  await expect(stranger.page).toHaveURL(page.url());
  expect([...problems, ...stranger.problems]).toEqual([]);
});

test('参加者は公開中だとわかるが、切り替えられない。所有者は設定からまとめてやめられる', async ({
  browser,
}) => {
  const host = await start(browser);
  const guest = await invite(browser, host.page);
  await write(host.page, 'お知らせ', ['はじめまして'], 'はじめまして');
  await openNote(guest.page, 'お知らせ');
  const url = await publish(host.page);

  // 開いたままの画面にも、すぐに出る。
  await guest.page.getByRole('button', { name: '公開中' }).click();
  const dialog = guest.page.getByRole('dialog');
  await expect(dialog.getByLabel('公開のURL')).toHaveValue(url);
  await expect(dialog.getByRole('button', { name: '公開を終了' })).toHaveCount(0);
  await dialog.getByRole('button', { name: '閉じる' }).click();
  await guest.page.getByLabel('ノートの操作').click();
  await expect(guest.page.getByRole('button', { name: '履歴' })).toBeVisible();
  await expect(guest.page.getByRole('button', { name: '一般公開', exact: true })).toHaveCount(0);

  await guest.page.goto('/projects/notes/settings');
  await expect(guest.page.getByRole('heading', { name: '一般公開しているノート' })).toBeVisible();
  await expect(guest.page.getByRole('button', { name: /公開を終了/ })).toHaveCount(0);

  await host.page.goto('/projects/notes/settings');
  await expect(host.page.getByRole('link', { name: 'お知らせ' })).toBeVisible();
  await expectAccessible(host.page);
  await host.page.getByRole('button', { name: '「お知らせ」の公開を終了' }).click();
  await expect(host.page.getByRole('heading', { name: '一般公開しているノート' })).toHaveCount(0);
  expect(await query('select 1 from notes where published_at is not null')).toEqual([]);
  expect([...host.problems, ...guest.problems]).toEqual([]);
});

test('運営する人が公開を止めると、所有者も公開し直せず、参加者に理由が見える', async ({
  browser,
}) => {
  // aliceは、所有者で、運営する人でもある。
  const host = await start(browser);
  const guest = await invite(browser, host.page);
  await write(host.page, '写真集', ['夏の写真'], '夏の写真');
  await openNote(guest.page, '写真集');
  const url = await publish(host.page);
  const stranger = await openAs(browser);
  await stranger.page.goto(url);
  await expect(stranger.page.getByRole('link', { name: 'support@example.com' })).toHaveAttribute(
    'href',
    /^mailto:support@example\.com\?.*%2Fprojects%2Fnotes%2F/,
  );

  const { page } = host;
  await page.goto(ADMIN_URL);
  await page.getByRole('link', { name: '公開ノートを開く' }).click();
  const field = page.getByLabel('公開ノートのURL');
  await field.fill('http://127.0.0.1/projects/notes');
  await page.getByRole('button', { name: 'ノートを確認' }).click();
  await expect(page.getByRole('alert')).toContainText('ノートのURLではない');
  await field.fill(url);
  await page.getByRole('button', { name: 'ノートを確認' }).click();
  await expect(page.getByRole('heading', { name: '「写真集」' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'alice@example.com' })).toBeVisible();
  await expect(page.getByRole('link', { name: '公開中のノートを開く' })).toHaveAttribute(
    'href',
    `${url}?view=public`,
  );
  await expectAccessible(page);
  await page
    .getByLabel('停止する理由')
    .fill('写真を撮った人から、無断で載せていると知らせがありました');
  await page.getByRole('button', { name: '公開を停止' }).click();
  await expect(page.getByRole('status')).toContainText('再公開できません');
  await expect(page.getByRole('heading', { name: '停止の履歴' })).toBeVisible();
  await expect(page.getByText('/projects/notes/notes/写真集')).toBeVisible();
  await expectAccessible(page);

  await stranger.page.reload();
  await expectClosed(stranger.page);

  // 開いたままの参加者の画面にも、すぐに出る。
  await guest.page.getByRole('button', { name: '公開が停止されています' }).click();
  await expect(guest.page.getByRole('dialog')).toContainText(
    '無断で載せていると知らせがありました',
  );
  await expectAccessible(guest.page);

  await page.goto('/projects/notes/settings');
  await expect(page.getByText('運営者が一般公開を停止しています。')).toBeVisible();
  await page.getByRole('link', { name: '写真集' }).click();
  const dialog = await openPublication(page);
  await expect(dialog).toContainText('運営者によって停止されています');
  await expect(dialog.getByRole('button')).toHaveText(['閉じる']);

  await page.goto(`${ADMIN_URL}/notes/publications`);
  await page.getByRole('button', { name: /再公開を許可/ }).click();
  await expect(page.getByText('再公開を許可しました')).toBeVisible();
  await stranger.page.reload();
  await expectClosed(stranger.page);
  await openNote(page, '写真集');
  expect(await publish(page)).toBe(url);
  await stranger.page.reload();
  await expect(stranger.page.getByRole('article')).toContainText('夏の写真');
  expect([...host.problems, ...guest.problems, ...stranger.problems]).toEqual([]);
});
