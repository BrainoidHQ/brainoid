import { expect, type Page, test } from '@playwright/test';
import {
  body,
  expectAccessible,
  openAs,
  query,
  ready,
  resetDatabase,
  type Sync,
  signIn,
  start,
  startSync,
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

const savePath = (shared: Record<string, string>) => `/save?${new URLSearchParams(shared)}`;
const titles = async () =>
  (await query<{ title: string }>('select title from notes order by title')).map(
    ({ title }) => title,
  );
const save = (page: Page) => page.getByRole('button', { name: '保存', exact: true });
const done = (page: Page) => page.getByRole('status');

test('共有したページは、ログインのあとも内容が残り、「保存」を押すと「Web記事」のノートになる', async ({
  browser,
}) => {
  const home = await start(browser);
  const { context, page, problems } = await openAs(browser);
  await page.setViewportSize({ width: 390, height: 780 });
  const shared = { url: 'https://example.com/a?utm_source=x', title: '[速報] 新しい本' };
  await page.goto(savePath(shared));
  await expect(page.getByText('Web記事の保存を続けられます')).toBeVisible();
  await signIn(page, 'alice@example.com');

  await expect(page.getByLabel('タイトル')).toHaveValue('（速報） 新しい本');
  await expect(page.getByLabel('URL')).toHaveValue('https://example.com/a');
  await expect(page.getByText('保存先：Notes')).toBeVisible();
  await expectAccessible(page);
  // 開いただけでは、何もできない。
  expect(await titles()).toEqual([]);

  await page.getByLabel('ひとこと').fill('あとで読む\n- [ ] 2章を試す');
  await save(page).click();
  await expect(done(page)).toContainText('「Notes」の（速報） 新しい本に保存しました。');
  await expect(save(page)).toBeHidden();
  await expectAccessible(page);
  expect(await titles()).toEqual(['Web記事', '（速報） 新しい本']);

  await done(page).getByRole('link', { name: '（速報） 新しい本' }).click();
  await ready(page);
  await expect(body(page)).toContainText('あとで読む');
  await expect(page.getByRole('link', { name: 'https://example.com/a' })).toBeVisible();

  // 同じページを、もう一度共有する。題名が届かなくてもよい。
  await page.goto(savePath({ text: '見て https://www.example.com/a/' }));
  await expect(page.getByText('保存済みです')).toBeVisible();
  await expect(page.getByLabel('タイトル')).toBeHidden();
  await page.getByLabel('ひとこと').fill('読んだ');
  await page.getByRole('button', { name: 'ひとことを追加' }).click();
  await expect(done(page)).toContainText('に、ひとことを追加しました。');
  expect(await titles()).toEqual(['Web記事', '（速報） 新しい本']);
  await done(page).getByRole('link').click();
  await ready(page);
  await expect(body(page)).toContainText('2章を試す');
  await expect(body(page)).toContainText('読んだ');

  // やることにも入る。
  await page.goto(`/projects/notes/notes/${encodeURIComponent('やること')}`);
  await expect(page.getByRole('checkbox', { name: '2章を試す' })).toBeVisible();
  expect(problems).toEqual([]);
  await context.close();
  await home.context.close();
});

test('保存先は、初めは選んでもらい、次からは前に保存したプロジェクトにする', async ({
  browser,
}) => {
  const { context, page, problems } = await start(browser);
  await page.goto('/');
  await page.getByLabel('新しいプロジェクトの名前').fill('Reading');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/projects\/reading$/);

  await page.goto(savePath({ url: 'https://example.com/a' }));
  // 題名が届かなければ、そこから書き始める。
  await expect(page.getByLabel('タイトル')).toBeFocused();
  await page.keyboard.type('手で書いた題名');
  await expect(page.getByLabel('保存先')).toHaveValue('');
  await save(page).click();
  await expect(done(page)).toBeEmpty();
  await page.getByLabel('保存先').selectOption('Reading');
  await save(page).click();
  await expect(done(page)).toContainText('「Reading」の手で書いた題名に保存しました。');

  await page.goto(savePath({ url: 'https://example.com/a', title: '題名' }));
  await expect(page.getByText('保存済みです')).toBeVisible();
  await expect(page.getByLabel('保存先').locator('option:checked')).toHaveText('Reading');
  // ほかのプロジェクトには、まだない。
  await page.getByLabel('保存先').selectOption('Notes');
  await expect(page.getByLabel('タイトル')).toHaveValue('題名');
  await expect(page.getByText('保存済みです')).toBeHidden();

  // サーバーが断ったときは、書いたものを残して、理由を見せる。
  await page.getByLabel('タイトル').fill('題名.icon');
  await save(page).click();
  await expect(page.getByRole('alert')).toContainText('.icon');
  await expect(page.getByLabel('タイトル')).toHaveValue('題名.icon');
  expect(problems).toEqual([]);
  await context.close();
});

test('Androidの共有ボタンに出すための設定を、ブラウザが読み取れる', async ({ browser }) => {
  const { context, page, problems } = await start(browser);
  const devtools = await context.newCDPSession(page);
  const { data = '', errors } = await devtools.send('Page.getAppManifest');
  expect(errors).toEqual([]);
  const { icons, share_target: target } = JSON.parse(data);
  for (const { src } of icons) {
    const icon = await page.request.get(src);
    expect(icon.headers()['content-type']).toBe('image/png');
  }
  // URLは、本文の欄に入って届く。
  const { title, text } = target.params;
  const shared = new URLSearchParams({ [title]: '記事の題名', [text]: 'https://example.com/a' });
  await page.goto(`${target.action}?${shared}`);
  await expect(page.getByLabel('タイトル')).toHaveValue('記事の題名');
  await expect(page.getByLabel('URL')).toHaveValue('https://example.com/a');
  await expect(page.getByLabel('ひとこと')).toHaveValue('');
  expect(problems).toEqual([]);
  await context.close();
});

test('何も届かずに開くと、共有ボタンとブックマークから開く方法を見せる', async ({ browser }) => {
  const { context, page, problems } = await start(browser);
  await page.goto('/');
  await page.getByRole('link', { name: '設定方法' }).click();
  await expect(page).toHaveURL(/\/save$/);
  await expect(page.getByRole('heading', { name: 'iPhoneの共有ボタンから開く' })).toBeVisible();
  await expectAccessible(page);

  const bookmark = (await page.locator('code', { hasText: 'javascript:' }).textContent()) ?? '';
  await page.goto('/projects/notes');
  await expect(page).toHaveTitle(/Notes/);
  const [opened] = await Promise.all([
    context.waitForEvent('page'),
    page.evaluate(bookmark.replace('javascript:', '')),
  ]);
  await expect(opened.getByLabel('URL')).toHaveValue(/\/projects\/notes$/);
  await expect(opened.getByRole('heading', { name: 'Web記事を保存' })).toBeVisible();
  // URLを貼って、手で保存することもできる。
  await opened.goto('/save');
  await opened.getByLabel('URL').fill('https://example.com/b');
  await opened.getByLabel('タイトル').fill('手で入れたページ');
  await save(opened).click();
  await expect(done(opened)).toContainText('手で入れたページに保存しました。');
  expect(problems).toEqual([]);
  await context.close();
});
