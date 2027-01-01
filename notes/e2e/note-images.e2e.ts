import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { FILES_DIR } from './playwright.config.ts';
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
} from './tools.ts';

/** 端末の画像を、ノートに入れる。外にある画像のURLは、images.e2e.tsで見る。 */

let sync: Sync | null = null;
test.beforeEach(async () => {
  await resetDatabase();
  await rm(FILES_DIR, { recursive: true, force: true });
  sync = await startSync();
});
test.afterEach(async () => {
  await sync?.stop();
  sync = null;
});

const PLACE = 'GPS 35.6812N 139.7671E';

interface Picture {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

/** ブラウザーで描いた画像。撮影した場所の情報も付ける。 */
async function draw(page: Page, name: string, color: string, side = 2400): Promise<Picture> {
  const encoded = await page.evaluate(
    async ([color, side]) => {
      const canvas = document.createElement('canvas');
      canvas.width = side;
      canvas.height = side / 2;
      const context = canvas.getContext('2d');
      if (!context) throw new Error();
      context.fillStyle = color;
      context.fillRect(0, 0, side, side / 2);
      context.fillStyle = '#fff';
      context.font = `${side / 12}px sans-serif`;
      context.fillText('Brainoid', side / 12, side / 4);
      return canvas.toDataURL('image/jpeg', 0.9).split(',')[1] ?? '';
    },
    [color, side] as const,
  );
  const jpeg = Buffer.from(encoded, 'base64');
  const exif = Buffer.from(`Exif\0\0${PLACE}`);
  const head = Buffer.from([0xff, 0xe1, 0, exif.length + 2]);
  const buffer = Buffer.concat([jpeg.subarray(0, 2), head, exif, jpeg.subarray(2)]);
  return { name, mimeType: 'image/jpeg', buffer };
}

/** 画像を、貼り付けるか、落とす。withTextなら、同じものの文字も付ける。 */
async function give(
  page: Page,
  how: 'paste' | 'drop',
  pictures: Picture[],
  { text = '', onto = '.text' } = {},
): Promise<void> {
  const files = pictures.map(({ name, mimeType, buffer }) => ({
    name,
    type: mimeType,
    content: buffer.toString('base64'),
  }));
  await page.evaluate(
    ([how, files, text, onto]) => {
      const data = new DataTransfer();
      for (const { name, type, content } of files) {
        const bytes = Uint8Array.from(atob(content), (char) => char.charCodeAt(0));
        data.items.add(new File([bytes], name, { type }));
      }
      if (text) data.setData('text/plain', text);
      const target = document.querySelector(onto);
      const box = target?.getBoundingClientRect() ?? new DOMRect();
      const options = { bubbles: true, cancelable: true };
      target?.dispatchEvent(
        how === 'paste'
          ? new ClipboardEvent('paste', { ...options, clipboardData: data })
          : new DragEvent('drop', {
              ...options,
              dataTransfer: data,
              clientX: box.left + 2,
              clientY: box.top + 10,
            }),
      );
    },
    [how, files, text, onto] as const,
  );
}

const figures = (page: Page) => body(page).locator('.ref-image img');
const IMAGE = String.raw`!\[\]\(/files/[0-9a-f-]{36}\)`;
/** 送り終えて、見えている。 */
async function expectShown(page: Page, count: number): Promise<void> {
  await expect(figures(page)).toHaveCount(count);
  await expect(page.locator('.image-state')).toHaveCount(0);
  for (const figure of await figures(page).all()) {
    await figure.scrollIntoViewIfNeeded();
    await expect
      .poll(() => figure.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(1600);
  }
}
const choose = async (page: Page, open: () => Promise<void>, pictures: Picture[]) => {
  const choosing = page.waitForEvent('filechooser');
  await open();
  await (await choosing).setFiles(pictures);
};
const problem = (page: Page) => page.locator('.reply-bar');
const facts = (page: Page) => page.locator('.facts');

test('貼り付け、ドラッグ、「/」の一覧、メニューから入れた画像が、ほかの人にも見える', async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const { page, problems } = await start(browser);
  const sea = await draw(page, '海.jpg', '#1f4e8c');
  const hill = await draw(page, '丘.jpg', '#2c6838');
  await openNote(page, '旅');
  await body(page).click();
  await page.keyboard.type('海に行った');
  await page.keyboard.press('Enter');
  await give(page, 'paste', [sea]);
  // 送り終えるのを待たずに、続きを書ける。
  await page.keyboard.type('続き');
  await expectShown(page, 1);
  await expect.poll(() => stored('旅')).toMatch(new RegExp(`^海に行った\n${IMAGE}\n続き$`));

  // 元に戻すと、画像だけがなくなる。
  await page.keyboard.press('Enter');
  await give(page, 'paste', [hill, sea]);
  await expectShown(page, 3);
  await page.keyboard.press('Control+z');
  await expect(figures(page)).toHaveCount(1);
  await expect(lines(page)).toHaveCount(4);

  // 空の行の案内は、あとから見えた画像の下に付いてくる。
  await page.keyboard.press('Control+Shift+z');
  await expectShown(page, 3);
  await page.keyboard.press('Control+End');
  const below = async () => {
    const [hint, last] = await Promise.all([
      page.locator('.line-hint').boundingBox(),
      figures(page).last().boundingBox(),
    ]);
    return hint && last ? hint.y - (last.y + last.height) : -1;
  };
  await expect.poll(below).toBeGreaterThanOrEqual(0);
  await page.keyboard.press('Control+z');
  await expect(figures(page)).toHaveCount(1);

  // 表を写したときに付いてくる画像は、使わない。
  await give(page, 'paste', [hill], { text: '表の文字' });
  await expect(lines(page).last()).toHaveText('表の文字');
  await expect(figures(page)).toHaveCount(1);

  // 落とした場所に入る。
  await give(page, 'drop', [hill]);
  await expectShown(page, 2);
  await expect(lines(page).first().locator('img')).toHaveCount(1);

  await lines(page).last().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/しゃしん');
  await expect(page.getByRole('listbox').getByRole('option')).toHaveText(['画像写真やURL']);
  await page.keyboard.press('Enter');
  const button = page.getByRole('button', { name: '写真や画像を選ぶ' });
  await expect(button).toBeFocused();
  await expectAccessible(page);
  await choose(page, () => button.click(), [hill, sea]);
  await expectShown(page, 4);
  await expect(button).toHaveCount(0);

  await page.getByLabel('ノートの操作').click();
  await choose(page, () => page.getByRole('button', { name: '画像を入れる' }).click(), [sea]);
  await expectShown(page, 5);
  await expectAccessible(page);

  const guest = await invite(browser, page);
  await openNote(guest.page, '旅');
  await expectShown(guest.page, 5);
  await openNote(page, '旅');
  await expectShown(page, 5);

  // 置き場の縮小版には、撮影した場所が入っていない。
  const files = (await readdir(FILES_DIR, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
  const contents = await Promise.all(files.map((file) => readFile(file)));
  const isSmall = (index: number) => files[index]?.endsWith('.small');
  expect(contents.filter((_, index) => isSmall(index)).length).toBeGreaterThanOrEqual(5);
  for (const [index, content] of contents.entries()) {
    expect(content.includes(PLACE)).toBe(!isSmall(index));
  }
  expect([...problems, ...guest.problems]).toEqual([]);
});

test('入れられない画像は、理由を伝えて本文から外し、送れなかった画像は、もう一度送れる', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  const sea = await draw(page, '海.jpg', '#1f4e8c');
  await openNote(page, '旅');
  await body(page).click();
  await page.keyboard.type('一');
  await page.keyboard.press('Enter');

  // ブラウザーで開けない形は、入れてからわかる。
  await give(page, 'paste', [
    { name: '花.heic', mimeType: 'image/heic', buffer: Buffer.from('x') },
  ]);
  await expect(problem(page)).toContainText(
    '「花.heic」を入れられませんでした。このブラウザーでは',
  );
  await expect(body(page).locator('.ref-image')).toHaveCount(0);
  await expectAccessible(page);
  await problem(page).getByRole('button', { name: '閉じる' }).click();
  await expect(problem(page)).toHaveCount(0);
  await give(page, 'drop', [
    { name: '図.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') },
  ]);
  await expect(problem(page)).toContainText('「図.svg」を入れられませんでした。JPEG、PNG');
  await problem(page).getByRole('button', { name: '閉じる' }).click();

  // 通信が切れたら、入れた場所に残し、つながってから送り直す。
  await page.context().setOffline(true);
  await lines(page).last().click();
  await give(page, 'paste', [sea]);
  await expect(problem(page)).toContainText('「海.jpg」を送れませんでした。つながりません');
  await expect(body(page).getByText('画像を送れませんでした')).toBeVisible();
  await expect(figures(page)).toHaveCount(1);
  await expectAccessible(page);
  await page.context().setOffline(false);
  await problem(page).getByRole('button', { name: 'もう一度送る' }).click();
  await expectShown(page, 1);
  await expect(problem(page)).toHaveCount(0);

  // 容量がいっぱいなら、空ける場所へ案内する。
  await query(
    `insert into drive.files (id, project_id, user_id, shelf, name, type, size, key, uploaded_at)
     select gen_random_uuid(), project_id, user_id, 'images', '大きな画像.png', 'image/png', 1073741824, 'big', now()
     from drive.files`,
  );
  await give(page, 'paste', [sea, sea]);
  await expect(problem(page)).toContainText('「海.jpg」など2枚を入れられませんでした');
  await expect(figures(page)).toHaveCount(1);
  await expect.poll(() => stored('旅')).toMatch(new RegExp(`^一\n${IMAGE}\n*$`));
  await expectAccessible(page);
  await problem(page).getByRole('link', { name: '容量を空ける' }).click();
  await expect(page).toHaveURL(/\/files$/);
  await expect(page.getByText(/^1GBのうち、1GBを使っています/)).toBeVisible();
  await expectAccessible(page);
  expect(problems).toEqual([]);
});

test('入れた画像の一覧から、ノートをたどり、ごみ箱に入れて、容量を空けられる', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  await openNote(page, '旅');
  await body(page).click();
  await give(page, 'paste', [await draw(page, '海.jpg', '#1f4e8c')]);
  await expectShown(page, 1);
  await expect.poll(() => query('select 1 from note_files')).toHaveLength(1);

  // 画像を押すと、ファイルの画面が開く。
  await figures(page).click();
  await expect(page.getByRole('heading', { name: '海.jpg' })).toBeVisible();
  await expect(page.getByRole('img', { name: '海.jpg' })).toBeVisible();
  await expectAccessible(page);
  // 保存する名前は、サーバーが決める。
  const address = await page.getByRole('link', { name: '保存' }).getAttribute('href');
  const saved = await page.request.get(address ?? '');
  expect(saved.headers()['content-disposition']).toBe(
    `attachment; filename*=UTF-8''${encodeURIComponent('海.jpg')}`,
  );
  await page.getByRole('button', { name: '「海.jpg」をごみ箱に入れる' }).click();
  await expect(page.getByText(/ごみ箱に入っています。.+に完全に消えます。/)).toBeVisible();
  await page.getByRole('link', { name: '旅' }).click();
  await expect(body(page).getByText('ごみ箱に入っている画像です')).toBeVisible();
  await expect(figures(page)).toHaveCount(0);

  await page.getByRole('link', { name: 'アカウント' }).click();
  await expect(page.getByText(/^1GBのうち、.+を使っています（ごみ箱の.+を含む）$/)).toBeVisible();
  await page.getByRole('link', { name: '入れた画像と録音を見る' }).click();
  const items = page.getByRole('main').getByRole('listitem');
  await expect(page.getByText('まだ何もありません。')).toBeVisible();
  await page.getByRole('link', { name: 'ごみ箱' }).click();
  await expect(items).toHaveCount(1);
  await expect(items).toContainText('「旅」');
  await expectAccessible(page);
  await page.getByRole('button', { name: '「海.jpg」を元に戻す' }).click();
  await expect(page.getByText('ごみ箱は空です。')).toBeVisible();
  await page.getByRole('link', { name: '入れたもの' }).click();
  await expect(items).toHaveCount(1);
  await expect(items.locator('img')).toBeVisible();
  await expectAccessible(page);

  await page.getByRole('button', { name: '「海.jpg」をごみ箱に入れる' }).click();
  await page.getByRole('link', { name: 'ごみ箱' }).click();
  await page.getByRole('button', { name: 'ごみ箱を空にする' }).click();
  await expectAccessible(page);
  await page.getByRole('button', { name: '完全に消す' }).click();
  await expect(page.getByText('ごみ箱は空です。')).toBeVisible();
  await expect(page.getByText('1GBのうち、0MBを使っています')).toBeVisible();
  expect(
    await readdir(FILES_DIR, { recursive: true, withFileTypes: true }).then((all) =>
      all.filter((one) => one.isFile()),
    ),
  ).toEqual([]);
  await openNote(page, '旅');
  await expect(body(page).getByText('画像を表示できません')).toBeVisible();
  expect(problems).toEqual([]);
});

test('画像の欄に入れた表紙が、一覧のカバーになり、公開したノートでも見える', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  await openNote(page, '銀河鉄道の夜');
  await body(page).click();
  await page.keyboard.type('型:: 本');
  await page.keyboard.press('Enter');
  await give(page, 'paste', [await draw(page, '線路.jpg', '#2c6838')]);
  await expectShown(page, 1);
  await openNote(page, '本');
  await page.getByLabel('種類').selectOption('クラス');
  await facts(page)
    .getByRole('button', { name: '「著者」「読んだ日」「評価」「表紙」を入れる' })
    .click()
    .catch(() => {});
  await openNote(page, '銀河鉄道の夜');
  const field = facts(page).getByRole('combobox', { name: '表紙' });
  await field.focus();
  await choose(page, () => facts(page).getByRole('button', { name: '画像を選ぶ' }).click(), [
    await draw(page, '表紙.jpg', '#1f4e8c', 1800),
  ]);
  const cover = facts(page).getByRole('img', { name: '画像' });
  await expect(cover).toBeVisible();
  await expect(facts(page).locator('.image-state')).toHaveCount(0);
  await expectAccessible(page);
  await expect.poll(() => query('select 1 from note_files')).toHaveLength(2);

  await page.goto('/projects/notes');
  const card = page.locator('.card', { hasText: '銀河鉄道の夜' });
  await expect
    .poll(() => card.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBe(1600);

  await openNote(page, '銀河鉄道の夜');
  await page.getByLabel('ノートの操作').click();
  await page.getByRole('button', { name: '一般公開' }).click();
  await page.getByRole('button', { name: '公開する' }).click();
  await expect(
    page.getByRole('dialog').getByRole('button', { name: '公開をやめる' }),
  ).toBeVisible();

  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(page.url());
  const shown = stranger.locator('article img');
  await expect(shown).toHaveCount(2);
  for (const image of await shown.all()) {
    await expect.poll(() => image.evaluate((one: HTMLImageElement) => one.naturalWidth)).toBe(1600);
  }
  await expectAccessible(stranger);
  const address = await shown.first().getAttribute('src');
  await stranger.goto(new URL('/projects/notes', page.url()).href);
  await expect
    .poll(() => stranger.locator('.card img').evaluate((one: HTMLImageElement) => one.naturalWidth))
    .toBe(1600);

  await page.getByRole('dialog').getByRole('button', { name: '公開をやめる' }).click();
  await expect.poll(async () => (await stranger.request.get(address ?? '')).status()).toBe(404);
  expect(problems).toEqual([]);
});

test('書き出したzipを取り込むと、画像ごと元に戻る', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '旅');
  await body(page).click();
  const sea = await draw(page, '海 (1).jpg', '#1f4e8c');
  await give(page, 'paste', [sea]);
  await expectShown(page, 1);
  await page.keyboard.type('海');
  await expect.poll(() => stored('旅')).toContain('海');
  await page.goto('/projects/notes/settings');
  const exporting = page.waitForEvent('download');
  await page.getByRole('button', { name: 'すべてのノートをMarkdownで書き出す' }).click();
  const zip = await readFile(await (await exporting).path());

  // ほかの人の、新しいプロジェクトに取り込む。
  await query('delete from notes');
  await query('delete from drive.files');
  await page.reload();
  const importing = page.getByLabel('ファイルを選んで取り込む');
  await importing.setInputFiles({ name: 'notes.zip', mimeType: 'application/zip', buffer: zip });
  await expect(page.getByText('1件のノートと、1枚の画像を読み取りました')).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: '1件のノートを取り込む' }).click();
  await expect(page.getByText('1枚の画像を入れました。')).toBeVisible();
  await openNote(page, '旅');
  await expectShown(page, 1);
  await expect(lines(page).last()).toHaveText('海');
  expect(await query('select name, size::int from drive.files')).toEqual([
    { name: '海 (1).jpg', size: sea.buffer.length },
  ]);

  // ほかの道具のMarkdownと画像を、一緒に選んでもよい。
  await page.goto('/projects/notes/settings');
  await importing.setInputFiles([
    {
      name: '山.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('![図](../images/hill.jpg)\n![外](https://img.example/a.png)'),
    },
    { ...(await draw(page, 'hill.jpg', '#2c6838')) },
    { ...(await draw(page, 'unused.jpg', '#2c6838')) },
  ]);
  await expect(page.getByText('1件のノートと、1枚の画像を読み取りました')).toBeVisible();
  await page.getByRole('button', { name: '1件のノートを取り込む' }).click();
  await expect(page.getByText('1枚の画像を入れました。')).toBeVisible();
  expect(await stored('山')).toMatch(
    /^!\[図\]\(\/files\/[0-9a-f-]{36}\)\n!\[外\]\(https:\/\/img\.example\/a\.png\)$/,
  );
  expect(problems).toEqual([]);
});
