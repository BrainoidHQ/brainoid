import { expect, type Page, test } from '@playwright/test';
import {
  body,
  expectAccessible,
  invite,
  lines,
  openNote,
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

const facts = (page: Page) => page.locator('.facts');
const related = (page: Page) => page.getByRole('complementary', { name: 'つながっているノート' });

async function writeNote(page: Page, title: string, text: readonly string[]): Promise<void> {
  await openNote(page, title);
  await body(page).click();
  for (const [n, line] of text.entries()) {
    if (n) await page.keyboard.press('Enter');
    await page.keyboard.type(line);
  }
}

test('本を書いた直後に、著者別の一覧に正しく出る', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await writeNote(page, '注文の多い料理店', ['type:: [[本]]', '著者:: [[宮沢賢治]]', '山猫の話']);
  // つながりのないノートには、何も足さない。
  await expect(related(page)).toHaveCount(0);

  await writeNote(page, '銀河鉄道の夜', ['type:: [[本]]', '著者:: [[宮沢賢治]]', '別れの話 ']);
  // 保存を待たずに、いま書いたリンクを押す。
  await facts(page).getByRole('link', { name: '宮沢賢治' }).click();
  await expect(page.getByLabel('タイトル')).toHaveValue('宮沢賢治');
  const group = related(page).locator('section').first();
  await expect(group.getByRole('heading')).toHaveText('著者');
  // 最後に書いた分が届く前に読むと、次に読み直す5秒後に揃う。
  const refreshed = { timeout: 10_000 };
  await expect(group.getByRole('listitem')).toHaveCount(2, refreshed);
  await expect(group.getByRole('listitem').first()).toContainText('銀河鉄道の夜');
  await expect(group.getByRole('listitem').first()).toContainText('別れの話', refreshed);
  await expectAccessible(page);

  await writeNote(page, 'こころ', ['type:: [[本]]', '著者:: [[夏目漱石]]', '']);
  await facts(page).getByRole('link', { name: '本', exact: true }).click();
  await expect(related(page).getByRole('heading', { level: 2 })).toHaveText('「本」のノート3件');
  await expect(related(page).getByRole('listitem')).toHaveText([/こころ/, /銀河鉄道/, /注文/]);
  await related(page).getByRole('button', { name: '著者別' }).click();
  await expect(page).toHaveURL(/\?by=/);
  const groups = related(page).locator('.groups > li');
  await expect(groups.getByRole('heading')).toHaveText(['宮沢賢治', '夏目漱石']);
  await expect(groups.first().locator('.card-title')).toHaveText([
    '銀河鉄道の夜',
    '注文の多い料理店',
  ]);
  await expect(groups.last().locator('.card-title')).toHaveText(['こころ']);
  await expectAccessible(page);
  // URLを渡せば、同じまとめ方で開く。
  await page.reload();
  await expect(groups).toHaveCount(2);

  // 著者のノートを作らなくても、開けば一覧が出る。まだ誰も指していない名前とは、色が違う。
  await writeNote(page, '別の本', ['著者:: [[宮沢賢治]]', '[[宮沢賢治]] と [[だれでもない]] ']);
  await expect(page.locator('.ref-note', { hasText: 'だれでもない' })).toHaveClass(/missing/);
  await expect(page.locator('.ref-note', { hasText: '宮沢賢治' })).not.toHaveClass(/missing/);

  // 関係名のノートには、その関係の先ごとの一覧が出る。
  await openNote(page, '著者');
  await expect(related(page).getByRole('heading', { level: 2 })).toHaveText(/著者ごとのノート/);
  await expect(groups).toHaveCount(2);

  // 本のノートの下には、同じ著者の別の本が出る。
  await openNote(page, '銀河鉄道の夜');
  await expect(related(page).getByRole('heading', { level: 2 })).toHaveText('宮沢賢治著者が同じ');
  await expect(related(page).getByRole('listitem')).toHaveText([/別の本/, /注文の多い料理店/]);
  expect(problems).toEqual([]);
});

test('ほかの人が書いたつながりも、開いたままの画面に出る', async ({ browser }) => {
  const alice = await start(browser);
  const bob = await invite(browser, alice.page);
  await writeNote(alice.page, '宮沢賢治', ['詩人']);
  await openNote(bob.page, 'まだない人');
  await writeNote(alice.page, '銀河鉄道の夜', ['著者:: [[宮沢賢治]]', '']);
  await openNote(alice.page, '宮沢賢治');
  await expect(related(alice.page).getByRole('listitem')).toHaveCount(1);

  await writeNote(bob.page, '雨ニモマケズ', ['著者:: [[宮沢賢治]]', '']);
  await expect(related(alice.page).getByRole('listitem')).toHaveCount(2, { timeout: 10_000 });
  // 著者を消すと、一覧からも消える。
  await facts(bob.page).getByRole('button', { name: '「宮沢賢治」を削除' }).click();
  await expect(related(alice.page).getByRole('listitem')).toHaveCount(1, { timeout: 10_000 });
  await expect(related(alice.page).getByRole('listitem')).toContainText('銀河鉄道の夜');
  expect([...alice.problems, ...bob.problems]).toEqual([]);
});

test('上の帯から、本文まで探せる', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await writeNote(page, '日記', ['朝は雨', '吾輩の猫を見た']);
  await writeNote(page, '猫', ['好きな動物']);
  await expect.poll(() => stored('猫')).toBe('好きな動物');

  // 書いている途中のノートからは、Enterを押すまで動かない。
  await page.keyboard.press('Control+k');
  const field = search(page);
  await expect(field).toBeFocused();
  await page.keyboard.type('猫');
  await expect(page.getByLabel('タイトル')).toHaveValue('猫');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`/projects/notes?q=${encodeURIComponent('猫')}`);
  await expect(field).toBeFocused();
  await expect(page.getByRole('listitem')).toHaveText([/^猫/, /^日記/]);
  await expect(page.getByRole('listitem').last().locator('mark')).toHaveText('猫');
  await expect(page.getByRole('listitem').last()).toContainText('吾輩の猫を見た');
  await expectAccessible(page);

  await page.getByRole('link', { name: /日記/ }).click();
  await expect(body(page)).toContainText('朝は雨');
  await expect(field).toHaveValue('');
  await page.goBack();
  await expect(field).toHaveValue('猫');
  await expect(page.getByRole('listitem')).toHaveCount(2);
  // 同じタイトルのノートがもうあるので、作る行は出ない。
  await expect(page.getByRole('link', { name: 'というノートを作成' })).toHaveCount(0);

  // 一覧では、書いている間に結果が変わる。
  await field.fill('の猫');
  await expect(page.getByRole('listitem')).toHaveText([/^日記/]);
  await expect(page.getByRole('link', { name: '「の猫」というノートを作成' })).toBeVisible();
  await expectAccessible(page);
  await field.fill('');
  await expect(page).toHaveURL(/\/projects\/notes$/);
  await expect(page.getByRole('listitem')).toHaveCount(2);

  await field.fill('どこにもない言葉');
  await expect(page.getByText('「どこにもない言葉」を含むノートはまだありません')).toBeVisible();
  await page.getByRole('link', { name: '「どこにもない言葉」というノートを作成' }).click();
  await expect(page.getByLabel('タイトル')).toHaveValue('どこにもない言葉');
  await expect(body(page)).toBeFocused();
  expect(problems).toEqual([]);
});

test('著者を書いているときは、前に書いた著者が先に候補に出る', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await writeNote(page, '夏の予定', ['海']);
  await writeNote(page, 'こころ', ['著者:: [[夏目漱石]]', '作家']);
  await expect.poll(() => stored('こころ')).toBe('作家');
  await writeNote(page, '坊っちゃん', ['著者:: [[夏']);
  await expect(page.getByRole('listbox').getByRole('option').first()).toHaveText('夏目漱石');
  await page.keyboard.press('Enter');
  await expect(body(page)).toHaveText('著者:: [[夏目漱石]]');
  await page.keyboard.press('Enter');
  await expect(facts(page)).toContainText('夏目漱石');
  expect(problems).toEqual([]);
});

test('2人が同時に同じ行を動かしたら、二重になったことを知らせ、片方だけ消せる', async ({
  browser,
}) => {
  // 同期サーバーを2回止めて、つなぎ直すのを待つ。
  test.setTimeout(60_000);
  const alice = await start(browser);
  const bob = await invite(browser, alice.page);
  await writeNote(alice.page, '順番', ['いちばん', 'にばん', 'さんばん']);
  await expect.poll(() => stored('順番')).toBe('いちばん\nにばん\nさんばん');
  await openNote(bob.page, '順番');
  await expect(lines(bob.page)).toHaveCount(3);
  await body(alice.page).click();
  await body(bob.page).click();

  // 互いの変更が届かないうちに、同じ行をまたがせる。
  await sync?.stop();
  for (const { page } of [alice, bob]) {
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('Alt+ArrowDown');
    await expect(lines(page)).toHaveText(['にばん', 'いちばん', 'さんばん']);
  }
  sync = await startSync();
  for (const { page } of [alice, bob]) {
    await expect(page.getByText('「にばん」の行が2つになりました')).toBeVisible({
      timeout: 20_000,
    });
    await expect(lines(page)).toHaveCount(4);
  }
  await expectAccessible(alice.page);
  // 2人が同時に押しても、1つは残る。先に届いたほうがボタンを消してしまわないよう、切ってから押す。
  await sync.stop();
  for (const { page } of [alice, bob]) {
    await page.getByRole('button', { name: '片方を削除' }).click();
    await expect(lines(page)).toHaveText(['にばん', 'いちばん', 'さんばん']);
    await expect(page.getByText('2つになりました')).toHaveCount(0);
  }
  sync = await startSync();
  // 消した後に書いた文字が相手に届けば、消したことも届いている。
  let last = 'さんばん';
  for (const writer of [alice, bob]) {
    await body(writer.page).click();
    await writer.page.keyboard.press('Control+End');
    await writer.page.keyboard.type('。');
    last += '。';
    for (const { page } of [alice, bob]) {
      await expect(lines(page)).toHaveText(['にばん', 'いちばん', last], { timeout: 20_000 });
    }
  }
  expect([...alice.problems, ...bob.problems]).toEqual([]);
});
