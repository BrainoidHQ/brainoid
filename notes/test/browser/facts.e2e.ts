import { expect, type Page, test } from '@playwright/test';
import {
  body,
  expectAccessible,
  invite,
  lines,
  openNote,
  query,
  ready,
  resetDatabase,
  type Sync,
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
const rows = (page: Page) => facts(page).locator('.fact');
const field = (page: Page, name: string) =>
  facts(page).getByRole('combobox', { name, exact: true });
/** 入力欄の候補。種類のプルダウンの選択肢は含まない。 */
const options = (page: Page) => page.getByRole('listbox').getByRole('option');
const related = (page: Page) => page.getByRole('complementary', { name: 'つながっているノート' });

/** 保存された欄。「著者: [[宮沢賢治]]」の形で、画面の順に並べる。 */
const storedFacts = async (title: string): Promise<string[]> => {
  const found = await query<{ name: string; values: string[] }>(
    `select o.name, o.values from note_properties o join notes p on p.id = o.note_id
     where p.title = $1 order by o.position`,
    [title],
  );
  return found.map(({ name, values }) => `${name}: ${values.join('、')}`);
};

async function addProperty(page: Page, name: string): Promise<void> {
  await facts(page).getByRole('button', { name: 'プロパティを追加' }).click();
  await page.keyboard.type(name);
  await expect(options(page).first()).toContainText(name);
  await page.keyboard.press('Enter');
  await expect(field(page, name)).toBeFocused();
}

/** クラス「本」に、著者と読んだ日を決める。 */
async function defineBook(page: Page): Promise<void> {
  await openNote(page, '本');
  await page.getByLabel('種類').selectOption('クラス');
  await addProperty(page, '著者');
  await page.keyboard.type('人物');
  await page.keyboard.press('Enter');
  await addProperty(page, '読んだ日');
  await page.keyboard.type('日付');
  await page.keyboard.press('Enter');
  await expect.poll(() => storedFacts('本')).toEqual(['著者: [[人物]]', '読んだ日: 日付']);
}

/** 型を選ぶ。 */
async function chooseType(page: Page, type: string): Promise<void> {
  await facts(page).getByRole('button', { name: '型を付ける' }).click();
  await page.keyboard.type(type);
  await expect(options(page).first()).toContainText(type);
  await page.keyboard.press('Enter');
}

test('クラスのノートで項目を決めると、その型のノートに欄が並び、一覧の列になる', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  await openNote(page, 'メモ');
  // 型のないノートには、小さなボタンのほかに何も出さない。
  await expect(rows(page)).toHaveCount(0);
  await expect(facts(page).getByRole('button')).toHaveText(['型を付ける']);

  await defineBook(page);
  await expectAccessible(page);

  await openNote(page, '銀河鉄道の夜');
  await chooseType(page, '本');
  // 選んだら、そのまま最初の欄に書ける。候補にない名前も書ける。
  await expect(field(page, '著者')).toBeFocused();
  await expectAccessible(page);
  await page.keyboard.type('宮沢賢治');
  await expect(options(page)).toHaveText(['宮沢賢治新しいノート', '宮沢賢治文字のまま']);
  await page.keyboard.press('Enter');
  // 何も書かずにEnterを押すと、次の欄へ進む。
  await page.keyboard.press('Enter');
  await expect(field(page, '読んだ日')).toBeFocused();
  await page.keyboard.type('2026-12-05');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(body(page)).toBeFocused();
  await page.keyboard.type('夜の旅');
  await expect.poll(() => stored('銀河鉄道の夜')).toBe('夜の旅');
  await expect
    .poll(() => storedFacts('銀河鉄道の夜'))
    .toEqual(['著者: [[宮沢賢治]]', '読んだ日: 2026-12-05']);

  // 空のままでもよい。欄は出るが、何も保存しない。
  await openNote(page, 'こころ');
  await chooseType(page, '本');
  await expect(field(page, '著者')).toBeFocused();
  await expect.poll(() => query(`select 1 from links where relation_key = '型'`)).toHaveLength(2);
  expect(await storedFacts('こころ')).toEqual([]);

  await facts(page).getByRole('link', { name: '本' }).click();
  await expect(page.getByLabel('タイトル')).toHaveValue('本');
  await related(page).getByRole('button', { name: 'リスト' }).click();
  const table = related(page).getByRole('table');
  await expect(table.getByRole('columnheader')).toHaveText(['タイトル', '著者', '読んだ日']);
  await expect(table.getByRole('row').nth(1)).toContainText('こころ');
  await expect(table.getByRole('row').nth(2)).toHaveText('銀河鉄道の夜宮沢賢治2026-12-05');
  await table.getByRole('button', { name: '読んだ日' }).click();
  await expect(page).toHaveURL(/sort=/);
  // 書いていないノートは、いつも最後になる。
  await expect(table.getByRole('row').nth(1)).toContainText('銀河鉄道の夜');
  await expectAccessible(page);
  expect(problems).toEqual([]);
});

test('本文に「著者:: 〇〇」と打つと欄に移り、1回で元に戻せる', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '銀河鉄道の夜');
  await body(page).click();
  await page.keyboard.type('著者:: [[宮沢賢治]]');
  await expect(page.getByText('Enterでプロパティの欄に移動')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText('著者宮沢賢治');
  await expect(lines(page)).toHaveText(['']);
  await expect(page.getByText('「著者」の欄に移しました')).toBeAttached();

  await page.keyboard.press('Control+z');
  await expect(rows(page)).toHaveCount(0);
  await expect(lines(page)).toHaveText(['著者:: [[宮沢賢治]]']);
  await page.keyboard.press('Control+y');
  await expect(rows(page)).toHaveCount(1);
  await expect(lines(page)).toHaveText(['']);

  // 同じ項目をもう一度書いても、欄は1つのまま、値が増える。型は、あとから書いたものに変わる。
  for (const line of ['著者:: [[藤城清治]]', 'type:: [[本]]', '型:: 絵本']) {
    await page.keyboard.type(line);
    await page.keyboard.press('Enter');
  }
  await expect(rows(page)).toHaveCount(1);
  await expect(facts(page).locator('.fact-type')).toHaveText('型絵本×');
  // 箇条書きの中と、Shiftを押しながら改行した行は、文章のまま残る。
  await page.keyboard.type('登場人物:: ジョバンニ');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('- 場所:: 銀河');
  await page.keyboard.press('Enter');
  await expect(rows(page)).toHaveCount(1);
  await expect.poll(() => stored('銀河鉄道の夜')).toBe('登場人物:: ジョバンニ\n- 場所:: 銀河\n- ');
  await expect
    .poll(() => storedFacts('銀河鉄道の夜'))
    .toEqual(['著者: [[宮沢賢治]]、[[藤城清治]]']);
  expect(problems).toEqual([]);
});

test('用意してあるクラスは、型に選ぶとノートになり、すぐに欄を書ける', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '銀河鉄道の夜');
  await facts(page).getByRole('button', { name: '型を付ける' }).click();
  await expect(options(page)).toHaveText([
    '本著者、読んだ日など',
    '人物所属、肩書きなど',
    'Web記事URL、著者など',
    '会議開催日、参加者など',
  ]);
  await expectAccessible(page);
  await options(page).first().click();
  await expect(field(page, '著者')).toBeFocused();
  await expect(rows(page).locator('dt')).toHaveText(['著者', '読んだ日', '評価', '表紙']);
  await page.keyboard.type('宮沢賢治');
  await page.keyboard.press('Enter');
  await expect.poll(() => storedFacts('銀河鉄道の夜')).toEqual(['著者: [[宮沢賢治]]']);
  // 選ばなかったクラスは、ノートになっていない。
  await expect
    .poll(() => query('select title, kind from notes order by title'))
    .toEqual([
      { title: '本', kind: 'class' },
      { title: '銀河鉄道の夜', kind: 'note' },
    ]);

  // 著者も、用意してある「人物」から始められる。書きかけの文字でも選べる。
  await facts(page).getByRole('link', { name: '宮沢賢治' }).click();
  await expect(page.getByLabel('タイトル')).toHaveValue('宮沢賢治');
  await ready(page);
  await facts(page).getByRole('button', { name: '型を付ける' }).click();
  await expect(options(page).first()).toHaveText('本');
  await page.keyboard.type('人');
  await expect(options(page)).toHaveText(['人物所属、肩書きなど', '人新しいノート']);
  await page.keyboard.press('Enter');
  await expect(field(page, '所属')).toBeFocused();

  // ふつうのノートなので、開いて欄を変えられる。変えた分は、どの本のノートにも効く。
  await openNote(page, '本');
  await expect(page.getByLabel('種類')).toHaveValue('class');
  await expect(body(page)).toContainText('型に「本」を選んだノート');
  await expectAccessible(page);
  await facts(page).getByRole('button', { name: '「数」を削除' }).click();
  await facts(page).getByRole('button', { name: '「評価」の欄を削除' }).click();
  await expect
    .poll(() => storedFacts('本'))
    .toEqual(['著者: [[人物]]', '読んだ日: 日付', '表紙: 画像']);
  await openNote(page, '銀河鉄道の夜');
  await expect(rows(page).locator('dt')).toHaveText(['著者', '読んだ日', '表紙']);
  expect(problems).toEqual([]);
});

test('自分で作った同じ名前のノートは変えず、クラスにしたときに、用意してある欄を入れられる', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  await openNote(page, '会議');
  await body(page).click();
  await page.keyboard.type('会議の進め方');
  await expect.poll(() => stored('会議')).toBe('会議の進め方');

  await openNote(page, '週の会議');
  await facts(page).getByRole('button', { name: '型を付ける' }).click();
  await expect(options(page)).toHaveText([/^本/, /^人物/, /^Web記事/]);
  await page.keyboard.type('会議');
  await expect(options(page).first()).toHaveText('会議');
  await page.keyboard.press('Enter');
  await facts(page).getByRole('link', { name: '「会議」のノート' }).click();
  await expect(page.getByLabel('タイトル')).toHaveValue('会議');
  await ready(page);
  await page.getByLabel('種類').selectOption('クラス');
  await expectAccessible(page);
  await facts(page).getByRole('button', { name: '「開催日」「参加者」「場所」を追加' }).click();
  await expect
    .poll(() => storedFacts('会議'))
    .toEqual(['開催日: 日付', '参加者: [[人物]]', '場所: 文字']);
  await expect(body(page)).toHaveText('会議の進め方');
  await page.keyboard.press('Escape');
  await openNote(page, '週の会議');
  await expect(rows(page).locator('dt')).toHaveText(['開催日', '参加者', '場所']);
  expect(problems).toEqual([]);
});

test('値を直す、消す、欄を消す', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '銀河鉄道の夜');
  await chooseType(page, '絵本');
  await expect(facts(page)).toContainText('種類を「クラス」にすると');
  await facts(page).getByRole('link', { name: '「絵本」のノート' }).click({ trial: true });
  await addProperty(page, '感想');
  await page.keyboard.type('よかった');
  await options(page).filter({ hasText: '文字のまま' }).click();
  await facts(page).getByRole('button', { name: '「よかった」を編集' }).click();
  await page.keyboard.type('。また読む');
  // 書きかけのまま離れても、なくならない。
  await body(page).click();
  await expect(rows(page)).toContainText('よかった。また読む');
  await expect.poll(() => storedFacts('銀河鉄道の夜')).toEqual(['感想: よかった。また読む']);

  await facts(page).getByRole('button', { name: '「感想」に追加' }).click();
  await page.keyboard.type('やめた');
  await page.keyboard.press('Escape');
  await expect(rows(page)).not.toContainText('やめた');
  await facts(page).getByRole('button', { name: '「よかった。また読む」を削除' }).click();
  await facts(page).getByRole('button', { name: '「感想」の欄を削除' }).click();
  await expect(rows(page)).toHaveCount(0);
  await facts(page).getByRole('button', { name: '型「絵本」を外す' }).click();
  await expect(facts(page).getByRole('button')).toHaveText(['型を付ける']);
  await expect.poll(() => storedFacts('銀河鉄道の夜')).toEqual([]);
  expect(problems).toEqual([]);
});

test('2人が同時に同じ項目を足しても、欄は1つになり、値はどちらも残る', async ({ browser }) => {
  const alice = await start(browser);
  const bob = await invite(browser, alice.page);
  await openNote(alice.page, '銀河鉄道の夜');
  await body(alice.page).click();
  await alice.page.keyboard.type('夜の旅');
  await expect.poll(() => stored('銀河鉄道の夜')).toBe('夜の旅');
  await openNote(bob.page, '銀河鉄道の夜');
  await expect(body(bob.page)).toHaveText('夜の旅');

  // 互いの変更が届かないうちに、同じ項目を足す。
  await sync?.stop();
  for (const [{ page }, name] of [
    [alice, '宮沢賢治'],
    [bob, '藤城清治'],
  ] as const) {
    await page.keyboard.press('Control+End');
    await body(page).click();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.type(`著者:: [[${name}]]`);
    await page.keyboard.press('Enter');
    await expect(rows(page)).toHaveCount(1);
  }
  sync = await startSync();
  for (const { page } of [alice, bob]) {
    await expect(rows(page).getByRole('link', { name: /宮沢賢治|藤城清治/ })).toHaveCount(2, {
      timeout: 20_000,
    });
    await expect(rows(page)).toHaveCount(1);
  }
  expect([...alice.problems, ...bob.problems]).toEqual([]);
});
