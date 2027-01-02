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
import { WORKER_URL } from '../../../app/test/playwright.config.ts';

/** 書いたノートを、自動で整えること。AIは代役で、「著者は〇〇。」と書いてある項目だけを埋める。 */

let sync: Sync | null = null;
test.beforeEach(async () => {
  await resetDatabase();
  sync = await startSync();
});
test.afterEach(async () => {
  await sync?.stop();
  sync = null;
});

const facts = (page: Page) => page.locator('.facts');
const row = (page: Page, name: string) =>
  facts(page)
    .locator('.fact')
    .filter({ has: page.getByRole('link', { name, exact: true }) });
const marks = (page: Page) => facts(page).getByRole('button', { name: /AIが入力しました/ });
const markOf = (page: Page, value: string) =>
  facts(page).getByRole('button', { name: `「${value}」はAIが入力しました` });
const undo = (page: Page) => facts(page).getByRole('button', { name: 'すべて元に戻す' });

const decided = async () =>
  (
    await query<{ name_key: string }>(
      'select name_key from tidied_fields where is_decided order by name_key',
    )
  ).map(({ name_key: key }) => key);

async function turnOn(page: Page): Promise<void> {
  await page.goto('/projects/notes/settings');
  await page.getByRole('button', { name: '自動整理をオンにする' }).click();
  await expect(page.getByRole('button', { name: '自動整理をオフにする' })).toBeVisible();
}

/** 書く手が止まってから、2分たったことにする。 */
async function wait(): Promise<void> {
  const isPlanned = () => query('select 1 from note_tidying where due_at is not null');
  await expect.poll(isPlanned).toHaveLength(1);
  await query("update note_tidying set due_at = now() - interval '1 second'");
  await fetch(`${WORKER_URL}/tick`, { method: 'POST' });
}

const TEXT = '友人に借りた本を読み終えた。著者は宮沢賢治。評価は4。とても静かな、いい話だった。';

test('書く手が止まると欄が埋まり、理由を見て、1回で元に戻せる', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await page.goto('/projects/notes/settings');
  // オフの間は、聞いたときだけ送ると約束している。
  await expect(page.getByText('質問したときだけ')).toBeVisible();
  await turnOn(page);
  await expect(page.getByText('質問したときだけ')).toBeHidden();
  await expect(page.getByText('料金は、オンにしたaliceさんの残高から差し引かれます')).toBeVisible();
  await expectAccessible(page);
  const guest = await invite(browser, page);

  await openNote(page, '銀河鉄道の夜');
  await body(page).click();
  await page.keyboard.type(TEXT);
  await expect.poll(() => stored('銀河鉄道の夜')).toContain(TEXT);
  await openNote(guest.page, '銀河鉄道の夜');
  await expect(marks(page)).toHaveCount(0);

  // 書いている行は、上に欄が増えても、画面の中で動かない。自分では合わせてくれないブラウザのふりをする。
  await page.evaluate(() => {
    document.documentElement.style.overflowAnchor = 'none';
  });
  await page.setViewportSize({ width: 390, height: 480 });
  await page.keyboard.press('End');
  for (let n = 0; n < 20; n++) await page.keyboard.press('Enter');
  await page.keyboard.type('書き続けている行');
  const line = page.locator('.text').getByText('書き続けている行');
  const placeOf = async () => (await line.boundingBox())?.y ?? 0;
  const before = await placeOf();
  await wait();

  await expect(marks(page)).toHaveCount(3);
  await expect(row(page, '著者')).toContainText('宮沢賢治');
  await expect(row(page, '評価')).toContainText('4');
  expect(Math.abs((await placeOf()) - before)).toBeLessThan(2);
  // 同じノートを開いているほかの人にも、そのまま届く。
  await expect(marks(guest.page)).toHaveCount(3);

  await page.evaluate(() => window.scrollTo(0, 0));
  await markOf(page, '宮沢賢治').click();
  const reason = facts(page).locator('.tidied-reason');
  await expect(reason).toContainText('著者は宮沢賢治');
  await expect(reason).toBeInViewport({ ratio: 1 });
  await expectAccessible(page);
  await reason.getByRole('button', { name: '正しい' }).click();
  await expect(marks(page)).toHaveCount(2);
  await expect(marks(guest.page)).toHaveCount(2);

  await undo(page).click();
  await expect(marks(page)).toHaveCount(0);
  await expect(undo(page)).toBeHidden();
  // 合っていると決めた値だけが残る。
  await expect(facts(page).getByRole('button', { name: '型を付ける' })).toBeVisible();
  await expect(row(page, '著者')).toContainText('宮沢賢治');
  await expect(row(page, '評価')).toHaveCount(0);
  await expect.poll(() => stored('銀河鉄道の夜')).toContain(TEXT);
  expect([...problems, ...guest.problems]).toEqual([]);
});

test('人が直すと印が消え、消した値は、書き足しても入れ直さない', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await turnOn(page);
  await openNote(page, '銀河鉄道の夜');
  await body(page).click();
  await page.keyboard.type(TEXT);
  await wait();
  await expect(marks(page)).toHaveCount(3);

  await row(page, '評価').getByRole('button', { name: '「4」を編集' }).click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('5');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(marks(page)).toHaveCount(2);
  await markOf(page, '宮沢賢治').click();
  await facts(page).getByRole('button', { name: '削除', exact: true }).click();
  await expect(marks(page)).toHaveCount(1);
  await expect.poll(decided).toEqual(['著者', '評価']);

  await body(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('また読みたい。');
  await expect.poll(() => stored('銀河鉄道の夜')).toContain('また読みたい');
  await wait();
  await expect
    .poll(() => query("select 1 from agent_runs where purpose = 'tidy' and status = 'done'"))
    .toHaveLength(2);
  await expect(marks(page)).toHaveCount(1);
  await expect(row(page, '評価')).toContainText('5');
  await expect(row(page, '著者')).not.toContainText('宮沢賢治');
  expect(problems).toEqual([]);
});
