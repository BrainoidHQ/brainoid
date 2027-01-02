import { expect, type Page, test } from '@playwright/test';
import {
  body,
  dayTitle,
  expectAccessible,
  invite,
  openNote,
  query,
  resetDatabase,
  type Sync,
  shortcuts,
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

const tasks = (page: Page) => page.getByRole('complementary', { name: 'やること' });
const box = (page: Page, name: string) => tasks(page).getByRole('checkbox', { name });

async function write(page: Page, title: string, text: readonly string[]): Promise<void> {
  await openNote(page, title);
  await body(page).click();
  for (const [n, line] of text.entries()) {
    if (n) await page.keyboard.press('Enter');
    await page.keyboard.type(line);
  }
}

test('やることは「やること」に集まり、その場で付けた印が、元のノートに付く', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  const [yesterday, tomorrow] = [await dayTitle(page, -1), await dayTitle(page, 1)];
  await openNote(page, 'やること');
  await expect(tasks(page)).toContainText('ここに集まります');

  await write(page, '旅行', ['[] 切符を買う', ...['傘', '靴', '本', '薬', '地図', '券']]);
  await write(page, '会議', [
    `[] 議事録 [[${yesterday}]]`,
    `[[${tomorrow}]]までに見積もりを送る`,
    '片付け',
  ]);
  await expect.poll(() => stored('会議')).toContain('片付け');
  await page.getByRole('link', { name: 'Notes', exact: true }).click();
  await shortcuts(page).getByRole('link', { name: 'やること' }).click();
  await expect(tasks(page).getByRole('heading')).toHaveText(
    ['今日まで', 'これから', '日付なし', '会議', '旅行'],
    { timeout: 10_000 },
  );
  // 文から離れた日付は、右に出る。文の一部なら、文の中に残る。
  await expect(tasks(page).getByRole('listitem').first()).toHaveText(/^議事録会議\d+月\d+日（.）$/);
  await expect(box(page, `${tomorrow}までに見積もりを送る`)).toBeVisible();
  // 長いリストは、途中まで出す。
  await expect(box(page, '地図')).toHaveCount(0);
  await tasks(page).getByRole('button', { name: '残りの2件も表示' }).click();
  await expect(box(page, '地図')).toBeVisible();
  await expectAccessible(page);

  await box(page, '切符を買う').check();
  await expect.poll(() => stored('旅行')).toContain('- [x] 切符を買う\n- [ ] 傘');
  await box(page, '議事録').check();
  await expect.poll(() => stored('会議')).toContain('- [x] 議事録');
  // 押した行は、離れるまで残り、並びも動かない。押し間違えたら、戻せる。
  await expect(tasks(page).getByRole('heading')).toHaveText([
    '今日まで',
    'これから',
    '日付なし',
    '会議',
    '旅行',
  ]);
  await expect(box(page, '切符を買う')).toBeChecked();
  await box(page, '議事録').uncheck();
  await expect.poll(() => stored('会議')).toContain('- [ ] 議事録');
  await expect(box(page, '議事録')).not.toBeChecked();

  await page.reload();
  await expect(box(page, '議事録')).toBeVisible();
  await expect(box(page, '切符を買う')).toHaveCount(0);

  // 元の行が書き換わっていたら、違う行に付けずに、そのことを伝える。
  await sync?.stop();
  sync = null;
  await query(`update note_tasks set mark = 'old' where text like '議事録%'`);
  await page.reload();
  await box(page, '議事録').click();
  await expect(tasks(page).getByRole('alert')).toContainText('変更または削除されました');
  await expect(box(page, '議事録')).not.toBeChecked();
  expect(problems).toEqual([]);
});

test('今日のノートには、今日の分と、過ぎて残っている分が出る', async ({ browser }) => {
  const { page, problems } = await start(browser);
  const [yesterday, today, tomorrow] = [
    await dayTitle(page, -1),
    await dayTitle(page),
    await dayTitle(page, 1),
  ];
  await write(page, '用事', [
    `[] 年賀状 [[${today}]]`,
    `店の予約 [[${yesterday}]]`,
    `洗車 [[${tomorrow}]]`,
    'いつか',
  ]);
  await expect.poll(() => stored('用事')).toContain('いつか');
  await write(page, '日記', [`[[${today}]]は晴れ`]);
  await expect.poll(() => stored('日記')).toContain('晴れ');

  await openNote(page, today);
  const items = tasks(page).getByRole('listitem');
  await expect(items).toHaveText([/^店の予約/, /^年賀状用事今日$/], { timeout: 10_000 });
  await expect(tasks(page).getByRole('heading')).toHaveText('今日までのやること');
  // やることとして出したノートは、リンクとして、もう一度は並べない。
  const related = page.getByRole('complementary', { name: 'つながっているノート' });
  await expect(related.getByRole('listitem')).toHaveText([/^日記/]);
  await expectAccessible(page);

  // 今日のノートに書き始めても、一覧はそのままで、印も付けられる。
  await body(page).click();
  await page.keyboard.type('[] 掃除');
  await expect.poll(() => stored(today)).toBe('- [ ] 掃除');
  await box(page, '店の予約').check();
  await expect.poll(() => stored('用事')).toContain('- [x] 店の予約');
  await expect(items).toHaveCount(2);

  await openNote(page, tomorrow);
  await expect(items).toHaveText([/^洗車/]);
  await expect(tasks(page).getByRole('heading')).toHaveText('この日のやること');
  await tasks(page).getByRole('link', { name: '「やること」でほかの項目も見る' }).click();
  await expect(box(page, 'いつか')).toBeVisible();
  await expect(box(page, '掃除')).toBeVisible();
  expect(problems).toEqual([]);
});

test('ほかの人に頼んだ分は、見たいときだけ出す。ほかの人が付けた印も、開いたまま伝わる', async ({
  browser,
}) => {
  const host = await start(browser);
  const guest = await invite(browser, host.page);
  await write(host.page, '分担', ['[] 会場 @bob ', '飲み物 @alice ', '片付け']);
  await expect.poll(() => stored('分担')).toContain('片付け');

  await write(host.page, 'やること', ['みんなの用事']);
  await expect.poll(() => stored('やること')).toBe('みんなの用事');
  await expect(box(host.page, '飲み物 @alice')).toBeVisible({ timeout: 10_000 });
  await expect(box(host.page, '会場 @bob')).toHaveCount(0);
  await host.page.getByRole('button', { name: 'ほかの人の分も見る（1件）' }).click();
  await expect(box(host.page, '会場 @bob')).toBeVisible();

  await openNote(guest.page, 'やること');
  await expect(box(guest.page, '会場 @bob')).toBeVisible();
  await box(guest.page, '片付け').check();
  await expect(box(host.page, '片付け')).toHaveCount(0);
  await expect(box(host.page, '飲み物 @alice')).toBeVisible();
  expect([...host.problems, ...guest.problems]).toEqual([]);
});
