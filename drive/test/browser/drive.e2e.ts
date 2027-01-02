import { readdir, rm } from 'node:fs/promises';
import { expect, type Page, test } from '@playwright/test';
import {
  choose,
  draw,
  expectShown,
  figures,
  give,
  IMAGE,
} from '../../../app/test/browser/pictures.ts';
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
  start,
  startSync,
  stored,
} from '../../../app/test/browser/tools.ts';
import { DRIVE_URL, FILES_DIR } from '../../../app/test/playwright.config.ts';

/** Brainoid Driveの画面。ノートに画像を入れるところは、note-images.e2e.tsで見る。 */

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

const tiles = (page: Page) => page.locator('.month .tile');
/** 見るものを切り替える。並ぶものが前と同じでも、前の一覧が消えてから先へ進む。 */
async function show(page: Page, name: string): Promise<void> {
  const link = page
    .getByRole('navigation', { name: '表示するファイル' })
    .getByRole('link', { name });
  await link.click();
  await expect(link).toHaveAttribute('aria-current', 'page');
}
/** 一覧の見本が、どれも見えている。 */
async function expectTiles(page: Page, names: string[]): Promise<void> {
  await expect(tiles(page).locator('img')).toHaveCount(names.length);
  for (const [index, name] of names.entries()) {
    const image = tiles(page).nth(index).locator('img');
    await expect(image).toHaveAttribute('alt', name);
    await image.scrollIntoViewIfNeeded();
    // 一覧には、小さな見本を使う。
    await expect.poll(() => image.evaluate((one: HTMLImageElement) => one.naturalHeight)).toBe(400);
  }
}
/** Driveを、初めて開く。Accountにはログインしているので、押すだけで入れる。 */
async function enter(page: Page): Promise<void> {
  await page.goto(DRIVE_URL);
  await entrance(page).click();
  await expect(page.getByRole('navigation', { name: '表示するファイル' })).toBeVisible();
}
const add = (page: Page, pictures: Parameters<typeof choose>[2]) =>
  choose(page, () => page.getByRole('button', { name: '画像を追加' }).click(), pictures);

test('ノートに入れた画像を、Driveで見つけて、ノートをたどり、片付けられる', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '旅');
  await body(page).click();
  await give(page, 'paste', [await draw(page, '海.jpg', '#1f4e8c')]);
  await expectShown(page, 1);
  await expect.poll(() => query('select 1 from note_files')).toHaveLength(1);

  // 画像を押すと、Driveのファイルの画面が開く。ログインは、尋ねずに済む。
  await figures(page).click();
  await expect(page).toHaveURL(new RegExp(`^${DRIVE_URL}/files/[0-9a-f-]{36}$`));
  await expect(page.getByRole('heading', { name: '海.jpg' })).toBeVisible();
  await expect(page.getByRole('img', { name: '海.jpg' })).toBeVisible();
  await expectAccessible(page);
  // 保存する名前は、サーバーが決める。
  const saved = await page
    .getByRole('link', { name: '保存' })
    .evaluate(async (link: HTMLAnchorElement) =>
      (await fetch(link.href)).headers.get('content-disposition'),
    );
  expect(saved).toBe(`attachment; filename*=UTF-8''${encodeURIComponent('海.jpg')}`);

  // ノートに出ているものを片付けるときは、先に確かめる。
  await page.getByRole('button', { name: 'ごみ箱に入れる' }).click();
  await expect(page.getByRole('dialog').getByRole('listitem')).toHaveText(['旅']);
  await expectAccessible(page);
  await page.getByRole('dialog').getByRole('button', { name: 'ごみ箱に入れる' }).click();
  await expect(page.getByText(/ごみ箱に入っています。.+に完全に削除されます。/)).toBeVisible();
  await page.getByRole('link', { name: '旅' }).click();
  await expect(body(page).getByText('ごみ箱に入っている画像です')).toBeVisible();

  // 前のURLで開いても、Driveの同じ場所へ移る。
  await page.goto('/files?in=trash');
  await expect(page).toHaveURL(`${DRIVE_URL}/?in=trash`);
  await expect(page.getByText(/^1GB中.+を使用中（ごみ箱の.+を含む）$/)).toBeVisible();
  await expectTiles(page, ['海.jpg']);
  await expectAccessible(page);
  await page.getByRole('button', { name: '選択', exact: true }).click();
  await tiles(page).click();
  await page.getByRole('button', { name: '元に戻す' }).click();
  await expect(page.getByText('ごみ箱は空です。')).toBeVisible();
  await show(page, 'すべて');
  await expectTiles(page, ['海.jpg']);
  await tiles(page).click();
  await page.getByRole('link', { name: '旅' }).click();
  await expectShown(page, 1);

  await page.goto('/');
  await page.getByRole('banner').getByRole('link', { name: 'Driveを開く' }).click();
  await tiles(page).click();
  await page.getByRole('button', { name: 'ごみ箱に入れる' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'ごみ箱に入れる' }).click();
  await page.getByRole('link', { name: '一覧に戻る' }).click();
  await expect(page.getByText('まだ何もありません。')).toBeVisible();
  await show(page, 'ごみ箱');
  await page.getByRole('button', { name: 'ごみ箱を空にする' }).click();
  await expectAccessible(page);
  await page.getByRole('button', { name: '完全に削除' }).click();
  await expect(page.getByText('ごみ箱は空です。')).toBeVisible();
  await expect(page.getByText('1GB中0MBを使用中')).toBeVisible();
  const left = await readdir(FILES_DIR, { recursive: true, withFileTypes: true });
  expect(left.filter((one) => one.isFile())).toEqual([]);
  await openNote(page, '旅');
  await expect(body(page).getByText('画像を表示できません')).toBeVisible();
  expect(problems).toEqual([]);
});

test('Driveに直接入れた画像を、あとからノートに貼れる', async ({ browser }) => {
  const { page, problems } = await start(browser);
  const [sea, hill] = [
    await draw(page, '海.jpg', '#1f4e8c'),
    await draw(page, '丘.jpg', '#2c6838'),
  ];
  await enter(page);
  await expect(page.getByText('まだ何もありません。')).toBeVisible();
  await expectAccessible(page);

  // プロジェクトが1つなら、どこに入れるかは聞かない。
  await add(page, [sea]);
  await expectTiles(page, ['海.jpg']);
  await expect(page.getByRole('region', { name: '追加中の画像' })).toHaveCount(0);

  // いくつもあれば、1回だけ聞く。前に入れたところを、次も選んでおく。
  await page.goto('/');
  await page.getByLabel('新しいプロジェクトの名前').fill('Trip');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/projects\/trip$/);
  await page.goto(DRIVE_URL);
  await expectTiles(page, ['海.jpg']);
  await give(page, 'drop', [hill], { onto: 'main' });
  const dialog = page.getByRole('dialog', { name: '1件の画像を追加' });
  await expect(dialog.getByText('自分だけが閲覧できます')).toBeVisible();
  await expectAccessible(page);
  await dialog.getByLabel('追加先のプロジェクト').selectOption('Trip');
  await dialog.getByRole('button', { name: '追加', exact: true }).click();
  await expectTiles(page, ['丘.jpg', '海.jpg']);
  await give(page, 'paste', [hill], { onto: 'body' });
  await expect(dialog.getByRole('combobox')).toHaveValue('trip');
  await dialog.getByRole('button', { name: 'キャンセル' }).click();
  await expect(dialog).toHaveCount(0);

  // 入れられないものは、理由を伝える。
  await give(page, 'drop', [{ name: '図.svg', mimeType: 'image/svg+xml', buffer: sea.buffer }], {
    onto: 'main',
  });
  await dialog.getByRole('button', { name: '追加', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('「図.svg」を追加できませんでした。JPEG');
  await expect(page.getByRole('button', { name: '再送信' })).toHaveCount(0);
  await expectAccessible(page);
  await page.getByRole('button', { name: '閉じる' }).click();

  await show(page, '未使用');
  await expectTiles(page, ['丘.jpg', '海.jpg']);
  await tiles(page).last().click();
  await expect(page.getByText('どのノートでも使われていません')).toBeVisible();
  await page.getByRole('button', { name: 'ノートに貼り付け用にコピー' }).click();
  await expect(page.getByText('コピーしました。「Notes」のノートに')).toBeVisible();
  await openNote(page, '旅');
  await body(page).click();
  await page.keyboard.press('Control+v');
  await page.keyboard.press('Enter');
  await expectShown(page, 1);
  await expect.poll(() => stored('旅')).toMatch(new RegExp(`^${IMAGE}\n*$`));
  await expect.poll(() => query('select 1 from note_files')).toHaveLength(1);
  await page.goto(`${DRIVE_URL}/?in=unlinked`);
  await expectTiles(page, ['丘.jpg']);
  expect(problems).toEqual([]);
});

test('見出しでプロジェクトを切り替えると、そこに入っているものだけが並び、そのまま入れられる', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  const [sea, hill, sky] = [
    await draw(page, '海.jpg', '#1f4e8c'),
    await draw(page, '丘.jpg', '#2c6838'),
    await draw(page, '空.jpg', '#4c8cc8'),
  ];
  const heading = (name: string) => page.getByRole('heading', { level: 1, name, exact: true });
  const tags = tiles(page).locator('.tag');
  await enter(page);
  // プロジェクトが1つなら、選ぶものはない。どこに入っているかも、1つずつには出さない。
  await expect(heading('Notes')).toBeVisible();
  await expect(page.getByText('自分だけのプロジェクトです')).toBeVisible();
  await expect(page.getByLabel('プロジェクト')).toHaveCount(0);
  await add(page, [sea]);
  await expectTiles(page, ['海.jpg']);
  await expect(tags).toHaveCount(0);

  await page.goto('/');
  await page.getByLabel('新しいプロジェクトの名前').fill('Trip');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/projects\/trip$/);
  const trip = '伊豆旅行の計画と持ち物とみんなで行きたいところの一覧';
  await query(`update projects set name = '${trip}' where slug = 'trip'`);
  await page.goto(DRIVE_URL);
  await expect(heading('すべてのプロジェクト')).toBeVisible();
  await expect(tags).toHaveText(['Notes']);
  const project = page.getByLabel('プロジェクト', { exact: true });
  await project.selectOption(trip);
  await expect(page).toHaveURL(`${DRIVE_URL}/?project=trip`);
  await expect(page).toHaveTitle(`${trip} | Brainoid Drive`);
  await expect(page.getByText('まだ何もありません。')).toBeVisible();

  // 見ているプロジェクトに、聞かずに入れる。落としても、貼り付けても同じ。
  await add(page, [hill]);
  await expectTiles(page, ['丘.jpg']);
  await give(page, 'drop', [sky], { onto: 'main' });
  await expectTiles(page, ['空.jpg', '丘.jpg']);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(tags).toHaveCount(0);
  await expectAccessible(page);

  // 種類を切り替えても、開いてから戻っても、読み込み直しても、見ているプロジェクトは変わらない。
  await show(page, '画像');
  await expect(page).toHaveURL(`${DRIVE_URL}/?kind=image&project=trip`);
  await tiles(page).last().click();
  await expect(heading('丘.jpg')).toBeVisible();
  await page.getByRole('link', { name: '一覧に戻る' }).click();
  await expectTiles(page, ['空.jpg', '丘.jpg']);
  await page.reload();
  await expect(heading(trip)).toBeVisible();
  await expectTiles(page, ['空.jpg', '丘.jpg']);

  await page.setViewportSize({ width: 375, height: 700 });
  await project.selectOption('すべてのプロジェクト');
  await expect(tags).toHaveText([trip, trip, 'Notes']);
  await expectAccessible(page);
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(await wide()).toBeLessThanOrEqual(0);
  await project.selectOption(trip);
  await expect(heading(trip)).toBeVisible();
  expect(await wide()).toBeLessThanOrEqual(0);

  // ごみ箱も、プロジェクトごとに見られる。空にすると全部が消えるので、絞っている間は押せない。
  await page.getByRole('button', { name: '選択', exact: true }).click();
  await tiles(page).first().click();
  await page.getByRole('button', { name: 'ごみ箱に入れる' }).click();
  await expectTiles(page, ['丘.jpg']);
  await show(page, 'ごみ箱');
  await expectTiles(page, ['空.jpg']);
  await expect(page.getByRole('button', { name: 'ごみ箱を空にする' })).toHaveCount(0);
  await project.selectOption('Notes');
  await expect(page.getByText('ごみ箱は空です。')).toBeVisible();
  await project.selectOption('すべてのプロジェクト');
  await expectTiles(page, ['空.jpg']);
  await expect(page.getByRole('button', { name: 'ごみ箱を空にする' })).toBeVisible();
  expect(problems).toEqual([]);

  // 抜けたプロジェクトや、なくなったプロジェクトのURLで開いたときは、すべてを見せる。
  await page.goto(`${DRIVE_URL}/?project=gone`);
  await expect(heading('すべてのプロジェクト')).toBeVisible();
  await expectTiles(page, ['丘.jpg', '海.jpg']);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('種類と時期で絞り、まとめて片付けて、すぐに戻せる。スマホでも、はみ出さない', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  const pictures = [];
  for (const name of ['海.jpg', '丘.jpg', '空.jpg']) {
    pictures.push(await draw(page, name, '#1f4e8c', 1700));
  }
  await enter(page);
  await add(page, pictures);
  await expect(tiles(page)).toHaveCount(3);
  await query(`update drive.files set created_at = '2026-11-30T15:00:00Z' where name = '海.jpg'`);
  await query(`update drive.files set created_at = '2026-11-30T14:59:00Z' where name = '丘.jpg'`);
  await page.setViewportSize({ width: 375, height: 700 });
  await page.reload();
  await expectTiles(page, ['空.jpg', '海.jpg', '丘.jpg']);
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(await wide()).toBeLessThanOrEqual(0);

  const month = page.getByLabel('時期');
  await month.selectOption('2026年12月');
  await expectTiles(page, ['海.jpg']);
  await show(page, '画像');
  await expect(month).toHaveValue('2026-12');
  await expectTiles(page, ['海.jpg']);
  await show(page, '録音');
  await expect(page.getByText('該当するファイルはありません。')).toBeVisible();
  await month.selectOption('すべての時期');
  await expect(page.getByText('まだ録音はありません。')).toBeVisible();
  await show(page, 'すべて');

  // 開いてから戻ると、見ていたところに戻る。
  await month.selectOption('2026年11月');
  await tiles(page).click();
  await expect(page.getByRole('heading', { name: '丘.jpg' })).toBeVisible();
  expect(await wide()).toBeLessThanOrEqual(0);
  await page.getByRole('link', { name: '一覧に戻る' }).click();
  await expect(page).toHaveURL(`${DRIVE_URL}/?month=2026-11`);
  await month.selectOption('すべての時期');

  await page.getByRole('button', { name: '選択', exact: true }).click();
  await tiles(page).first().click();
  await expect(tiles(page).first()).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'すべて選択' }).click();
  await expect(page.getByText('3件を選択中')).toBeVisible();
  await tiles(page).last().click();
  await expectAccessible(page);
  expect(await wide()).toBeLessThanOrEqual(0);
  await page.getByRole('button', { name: 'ごみ箱に入れる' }).click();
  await expectTiles(page, ['丘.jpg']);
  await expect(page.getByText('2件をごみ箱に入れました')).toBeVisible();
  await page.getByRole('button', { name: '元に戻す' }).click();
  await expectTiles(page, ['空.jpg', '海.jpg', '丘.jpg']);

  // ほかの人が入れたものも見える。片付けられるのは、入れた人と、プロジェクトの所有者だけ。
  const guest = await invite(browser, page);
  await enter(guest.page);
  await expect(tiles(guest.page)).toHaveCount(3);
  await expect(guest.page.getByRole('button', { name: '選択', exact: true })).toHaveCount(0);
  await tiles(guest.page).first().click();
  await expect(guest.page.getByText('alice')).toBeVisible();
  await expect(guest.page.getByRole('button', { name: 'ごみ箱に入れる' })).toHaveCount(0);
  expect([...problems, ...guest.problems]).toEqual([]);
});

test('ログインしていない人は、ログインすると、開こうとしていた画面に戻る', async ({ browser }) => {
  const { problems } = await start(browser);
  const { page } = await openAs(browser);
  await page.goto(`${DRIVE_URL}/?kind=image`);
  await expectAccessible(page);
  await entrance(page).click();
  await expect(page.getByText('Brainoid Driveに戻ります')).toBeVisible();
  await page.getByLabel('開発用のメールアドレス').fill('alice@example.com');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(page).toHaveURL(`${DRIVE_URL}/?kind=image`);
  await expect(page.getByText('まだ画像はありません。')).toBeVisible();
  expect(problems).toEqual([]);
});
