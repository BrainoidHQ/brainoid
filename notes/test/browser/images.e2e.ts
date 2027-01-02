import { expect, type Page, test } from '@playwright/test';
import {
  body,
  expectAccessible,
  lines,
  openNote,
  query,
  resetDatabase,
  type Sync,
  search,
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

const HOST = 'https://img.example';
const PICTURE =
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="180"><rect width="120" height="180" fill="#37607f"/></svg>';

/** 外部の画像の置き場所の代わり。読まれたURLを返す。missingを含むURLには、画像がない。 */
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
const facts = (page: Page) => page.locator('.facts');
const field = (page: Page, name: string) =>
  facts(page).getByRole('combobox', { name, exact: true });
const options = (page: Page) => page.getByRole('listbox').getByRole('option');

/** クラス「本」の「表紙」に、画像を入れると決める。 */
async function defineBook(page: Page): Promise<void> {
  await openNote(page, '本');
  await page.getByLabel('種類').selectOption('クラス');
  await facts(page).getByRole('button', { name: 'プロパティを追加' }).click();
  await page.keyboard.type('表紙');
  await expect(options(page).first()).toContainText('表紙');
  await page.keyboard.press('Enter');
  await expect(field(page, '表紙')).toBeFocused();
  await page.keyboard.type('画像');
  await expect(options(page).first()).toHaveText('画像表紙や顔写真');
  await page.keyboard.press('Enter');
}

test('画像のURLを貼ると画像になり、「/」の一覧からも入れられる', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await serveImages(page);
  await openNote(page, '図');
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
  await expect(options(page)).toHaveText(['画像写真やURL']);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: '写真や画像を選ぶ' })).toBeFocused();
  const url = page.getByLabel('画像のURL');
  await url.click();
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

test('クラスで決めた画像の欄が、カバー画像になり、グリッドの一覧に並ぶ', async ({ browser }) => {
  const { page, problems } = await start(browser);
  const asked = await serveImages(page);
  await defineBook(page);

  await openNote(page, '銀河鉄道の夜');
  await facts(page).getByRole('button', { name: '型を付ける' }).click();
  await page.keyboard.type('本');
  await expect(options(page).first()).toContainText('本');
  await page.keyboard.press('Enter');
  await expect(field(page, '表紙')).toBeFocused();
  await expect(field(page, '表紙')).toHaveAttribute('placeholder', '画像のURLを貼り付け');
  await paste(page, `${HOST}/cover?id=1`);
  await expect(options(page)).toHaveText([`${HOST}/cover?id=1画像`]);
  await page.keyboard.press('Enter');
  const cover = facts(page).getByRole('img', { name: '画像' });
  await expect(cover).toBeVisible();
  await page.keyboard.press('Escape');
  await expectAccessible(page);

  // 直すときは、記号を見せずに、URLだけを書き換える。
  await facts(page).getByRole('button', { name: '「画像」を編集' }).click();
  await expect(field(page, '表紙（画像）')).toHaveValue(`${HOST}/cover?id=1`);
  await field(page, '表紙（画像）').fill(`${HOST}/cover?id=2`);
  await page.keyboard.press('Enter');
  await expect(cover).toHaveAttribute('src', `${HOST}/cover?id=2`);
  await expect
    .poll(() => query(`select values from note_properties where name = '表紙' order by values`))
    .toEqual([{ values: [`![](${HOST}/cover?id=2)`] }, { values: ['画像'] }]);

  await openNote(page, '旅のメモ');
  await body(page).click();
  await page.keyboard.type('記念館に行った');
  await expect.poll(() => stored('旅のメモ')).toBe('記念館に行った');

  await page.goto('/projects/notes');
  const list = page.getByRole('main').getByRole('listitem');
  await expect(list).toHaveCount(3);
  // 選ぶまでは、グリッドで見せる。
  const form = page.getByRole('group', { name: '一覧の形式' });
  await expect(form.getByRole('button', { name: 'グリッド' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const card = (name: string) => list.filter({ hasText: name });
  await expect(card('銀河鉄道の夜').locator('img')).toHaveAttribute('src', `${HOST}/cover?id=2`);
  await expect(card('旅のメモ')).toHaveText('旅のメモ記念館に行った');
  await expectAccessible(page);

  // 探した結果は、いつもリストで出る。
  await search(page).fill('銀河');
  await page.keyboard.press('Enter');
  await expect(list).toHaveCount(1);
  await expect(page.getByRole('main').locator('img')).toHaveCount(0);
  await search(page).fill('');
  await expect(card('銀河鉄道の夜').locator('img')).toBeVisible();

  // 選んだ形式は、次に開いたときも同じ。リストなら、画像は読みに行かない。
  await form.getByRole('button', { name: 'リスト' }).click();
  await expect(page.locator('.card')).toHaveCount(0);
  asked.length = 0;
  await page.reload();
  await expect(list).toHaveCount(3);
  await expect(page.locator('.card')).toHaveCount(0);
  expect(asked).toEqual([]);
  await expectAccessible(page);
  await card('銀河鉄道の夜').getByRole('link').click();
  await expect(page.getByLabel('タイトル')).toHaveValue('銀河鉄道の夜');
  expect(problems).toEqual([]);
});

test('クラスのノートの一覧も、まとめ方を選んだまま、グリッドで見られる', async ({ browser }) => {
  test.setTimeout(60_000);
  const { page, problems } = await start(browser);
  await serveImages(page);
  await defineBook(page);
  /** 本文に書いて、欄に移す。貼った画像も、行ごと移る。 */
  const write = async (title: string, author: string, cover?: string) => {
    await openNote(page, title);
    await body(page).click();
    await page.keyboard.type('型:: 本');
    await page.keyboard.press('Enter');
    await page.keyboard.type(`著者:: [[${author}]]`);
    await page.keyboard.press('Enter');
    if (cover) {
      await page.keyboard.type('表紙:: ');
      await paste(page, cover);
      await expect(figures(page)).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(facts(page).getByRole('img', { name: '画像' })).toBeVisible();
    }
    await expect
      .poll(() =>
        query(`select 1 from links l join notes p on p.id = l.source_id where p.title = $1`, [
          title,
        ]),
      )
      .toHaveLength(2);
  };
  await write('いちばん', '宮沢賢治', `${HOST}/a.png`);
  await write('にばん', '夏目漱石');
  await write('さんばん', '宮沢賢治', `${HOST}/c.png`);

  await openNote(page, '本');
  const related = page.getByRole('complementary', { name: 'つながっているノート' });
  const cards = related.locator('.card');
  const choose = (name: string) => related.getByRole('button', { name, exact: true }).click();
  await expect(cards).toHaveCount(3);
  await choose('リスト');
  await expect(related.getByRole('table')).toBeVisible();
  // 表で選んだ順は、グリッドにしても変わらない。
  await choose('タイトル');
  await choose('グリッド');
  await expect(related.getByRole('table')).toHaveCount(0);
  await expect(cards).toContainText(['いちばん', 'さんばん', 'にばん']);
  await choose('新しい順');
  await expect(cards).toContainText(['さんばん', 'にばん', 'いちばん']);
  await expect(cards.first().locator('img')).toHaveAttribute('src', `${HOST}/c.png`);

  await choose('著者別');
  await expect(related.getByRole('heading', { level: 3 })).toHaveText(['宮沢賢治', '夏目漱石']);
  await expect(cards).toContainText(['さんばん', 'いちばん', 'にばん']);
  await expectAccessible(page);

  // 形式は、一覧ごとに覚える。ほかの一覧は、選ぶまでグリッドのまま。
  await choose('リスト');
  await expect(cards).toHaveCount(0);
  await page.reload();
  await expect(related.getByRole('heading', { level: 3 })).toHaveCount(2);
  await expect(cards).toHaveCount(0);
  await page.goto('/projects/notes');
  await expect(page.locator('.card')).toHaveCount(4);
  await openNote(page, '著者');
  await expect(related.getByRole('heading', { level: 3 })).toHaveCount(2);
  await expect(cards).toHaveCount(3);
  expect(problems).toEqual([]);
});
