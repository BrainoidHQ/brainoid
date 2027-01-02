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
  watchGrowth,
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

const bar = (page: Page) => page.locator('.reply-bar');
const panel = (page: Page) => page.getByRole('dialog', { name: /^AI/ });
const runs = async () => {
  const [row] = await query<{ count: number }>('select count(*)::int as count from agent_runs');
  return row?.count ?? 0;
};

/** 「@」の候補からAIを選んで、質問を書く。Enterはまだ押さない。 */
async function typeQuestion(page: Page, question: string): Promise<void> {
  await page.keyboard.type('@A');
  await page.getByRole('option', { name: '@AI' }).click();
  await page.keyboard.type(question);
}

test('「@AI」と書いてEnterを押すと、下に返事が来て、読んだノートがわかる', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '宮沢賢治');
  await body(page).click();
  await page.keyboard.type('岩手の人');
  await expect.poll(() => stored('宮沢賢治')).toBe('岩手の人');

  await openNote(page, '銀河鉄道の夜');
  await body(page).click();
  await page.keyboard.type('[[宮沢賢治]]の本');
  await page.keyboard.press('Enter');
  await typeQuestion(page, 'どんな話？');
  await expect(lines(page).nth(1)).toHaveClass(/asking/);
  await expect(lines(page).nth(1).locator('.to-ai')).toHaveText('@AI');
  await expectAccessible(page);
  await page.keyboard.press('Enter');
  await expect(page.locator('.asking')).toHaveCount(0);
  await expect(bar(page)).toContainText('AIに聞いています');
  await expect(bar(page)).toContainText('AIが書いています');
  await expect(page.getByRole('list', { name: '閲覧中の人' })).toContainText('AI');

  // 返事を待たずに、そのまま次を書ける。
  await page.keyboard.type('返事を待つ間のメモ');
  await expect(body(page)).toContainText('以上です。');
  await expect(lines(page)).toHaveText([
    /宮沢賢治/,
    /どんな話？/,
    /これは代役の返事です。聞かれたことは「どんな話？」です。/,
    '読んだノートは2つです。',
    /宮沢賢治/,
    '以上です。',
    '返事を待つ間のメモ',
  ]);
  await expect(lines(page).nth(3).locator('.bold')).toHaveText('2つ');
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByRole('list', { name: '閲覧中の人' })).not.toContainText('AI');

  // アイコンや「参考」が入っても、行の高さは罫線からずれない。
  for (const n of [1, 2]) expect((await lines(page).nth(n).boundingBox())?.height).toBe(28);

  const icon = lines(page).nth(2).locator('.ref-icon');
  await expect(icon).toContainText('参考1件');
  await icon.click();
  await expect(panel(page)).toContainText('この返事の作成時に読んだノート');
  await expect(panel(page).getByRole('link')).toHaveText(['宮沢賢治']);
  await expectAccessible(page);
  await page.keyboard.press('Escape');
  await expect(panel(page)).toHaveCount(0);

  await expect
    .poll(() => stored('銀河鉄道の夜'))
    .toBe(
      [
        '[[宮沢賢治]]の本',
        '@AI どんな話？',
        '- [[AI.icon]] これは代役の返事です。聞かれたことは「どんな話？」です。',
        '- 読んだノートは**2つ**です。',
        '  - [[宮沢賢治]]',
        '- 以上です。',
        '返事を待つ間のメモ',
      ].join('\n'),
    );
  // 開き直しても、読んだノートは残っている。
  await page.reload();
  await expect(lines(page).nth(2)).toContainText('参考1件');
  await lines(page).nth(2).locator('.ref-icon').click();
  await panel(page).getByRole('link').click();
  await expect(page.getByLabel('タイトル')).toHaveValue('宮沢賢治');
  expect(problems).toEqual([]);
});

test('短い返事も、一度に現れずに、打つように少しずつ増える', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '相談');
  await body(page).click();
  await typeQuestion(page, 'どう思う？');
  const growth = await watchGrowth(page);
  await page.keyboard.press('Enter');
  await expect(body(page)).toContainText('以上です。');
  const sizes = await growth();
  expect(sizes.length, sizes.join(' ')).toBeGreaterThan(7);
  expect(problems).toEqual([]);
});

test('Webを検索した返事には、使ったノートへのリンクが付く', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '調べもの');
  await body(page).click();
  await typeQuestion(page, '今日のニュースを検索して');
  await page.keyboard.press('Enter');
  await expect(body(page)).toContainText('出典：');
  await expect(bar(page)).toHaveCount(0);
  const outside = body(page).locator('a[href^="https://"]');
  await expect(outside).toHaveText([/代役のニュース/, /代役の図鑑/]);
  await expectAccessible(page);
  await expect
    .poll(() => stored('調べもの'))
    .toBe(
      [
        '@AI 今日のニュースを検索して',
        '- [[AI.icon]] これは代役の返事です。聞かれたことは「今日のニュースを検索して」です。',
        '- 読んだノートは**1つ**です。',
        '- Webで調べました。[代役のニュース](https://example.com/news)',
        '- 以上です。',
        '- 出典：[代役の図鑑](https://example.com/book)',
        '',
      ].join('\n'),
    );
  expect(problems).toEqual([]);
});

test('質問に書いたURLの記事を読んで答える', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await openNote(page, '調べもの');
  await body(page).click();
  await typeQuestion(page, 'https://example.com/paper を読んで');
  await page.keyboard.press('Enter');
  await expect(body(page)).toContainText('記事を丸ごと読みました。');
  await expect(bar(page)).toHaveCount(0);
  // 読んだ記事のURLは、返事の中でもリンクのまま残る。
  await expect(body(page).locator('a[href="https://example.com/paper"]')).toHaveCount(2);
  expect(problems).toEqual([]);
});

test('長い返事の途中で2人が書いても、どちらの文字も消えない', async ({ browser }) => {
  test.setTimeout(90_000);
  const alice = await start(browser);
  const bob = await invite(browser, alice.page);
  await openNote(alice.page, '相談');
  await body(alice.page).click();
  await alice.page.keyboard.type('上の行');
  await alice.page.keyboard.press('Enter');
  await typeQuestion(alice.page, '長く教えて');
  await openNote(bob.page, '相談');
  await expect(body(bob.page)).toContainText('長く教えて');
  await alice.page.keyboard.press('Enter');

  // aliceは下の行に、bobは返事の中に、書き続ける。途中で同期サーバーも入れ替える。
  const typed = { alice: '', bob: '' };
  await expect(lines(bob.page).nth(3)).toContainText('読んだノート');
  await lines(bob.page).nth(3).click();
  await bob.page.keyboard.press('End');
  for (let n = 0; n < 12; n++) {
    typed.alice += `あ${n}、`;
    typed.bob += `い${n}、`;
    await alice.page.keyboard.type(`あ${n}、`, { delay: 15 });
    await bob.page.keyboard.type(`い${n}、`, { delay: 15 });
    if (n === 5) {
      await sync?.stop();
      sync = await startSync();
    }
  }
  await expect(body(alice.page)).toContainText('以上です。', { timeout: 30_000 });
  await expect(body(alice.page)).toContainText(typed.bob);
  await expect(body(bob.page)).toContainText(typed.alice);
  await expect.poll(() => stored('相談')).toContain(typed.alice);
  await expect.poll(() => stored('相談')).toContain(typed.bob);

  const saved = await stored('相談');
  expect(saved).toContain(`読んだノートは**1つ**です。${typed.bob}`);
  for (let n = 1; n <= 24; n++) expect(saved).toContain(`  - ${n}行目の、長い返事の続き\n`);
  for (const { page, problems } of [alice, bob]) {
    await expect.poll(async () => (await lines(page).allInnerTexts()).length).toBe(30);
    expect(problems).toEqual([]);
  }
  // 聞いた人にだけ知らせを出す。もう1人の画面は、返事の文字が増えるだけ。
  await expect(bar(bob.page)).toHaveCount(0);
});

test('止める、うまくいかない、もう一度聞く', async ({ browser }) => {
  const { page, problems } = await start(browser);
  // まだないノートの1行目からでも聞ける。
  await openNote(page, '新しいノート');
  await page.keyboard.type('');
  await typeQuestion(page, '長く教えて');
  await page.keyboard.press('Enter');
  await expect(lines(page).nth(1)).toContainText('代役');
  await bar(page).getByRole('button', { name: '停止' }).click();
  await expect(bar(page)).toHaveCount(0);
  const count = await lines(page).count();
  expect(count).toBeLessThan(20);
  await page.waitForTimeout(800);
  expect(await lines(page).count()).toBe(count);
  await lines(page).nth(1).locator('.ref-icon').click();
  await expect(panel(page)).toContainText('途中で停止した返事です');
  await page.keyboard.press('Escape');

  await openNote(page, '失敗するノート');
  await typeQuestion(page, '失敗する？');
  await page.keyboard.press('Enter');
  await expect(bar(page)).toContainText('混み合っているため');
  await expectAccessible(page);
  await expect(lines(page)).toHaveCount(2);
  await bar(page).getByRole('button', { name: 'もう一度聞く' }).click();
  await expect(bar(page)).toContainText('AIに聞いています');
  await expect(bar(page)).toContainText('混み合っているため');
  await bar(page).getByRole('button', { name: '閉じる' }).click();
  await expect(bar(page)).toHaveCount(0);

  await query('update account.credits set remaining = 0');
  await openNote(page, '上限のノート');
  await typeQuestion(page, 'まだ聞ける？');
  await page.keyboard.press('Enter');
  await expect(bar(page)).toContainText('AIの残高が足りません');
  await page.goto('/projects/notes/settings');
  await page.getByRole('link', { name: '自分の残高を見る' }).click();
  await expect(page.locator('.amount')).toHaveText('0円');
  await expect(page.getByText('残りの残高は、自分でAIを使うときに利用できます')).toBeVisible();
  await expectAccessible(page);
  expect(problems).toEqual([]);
});

test('続けて2つ聞いても、切れている間に聞いてやめても、思ったとおりになる', async ({ browser }) => {
  const { page, context, problems } = await start(browser);
  await openNote(page, '相談');
  await body(page).click();
  for (const question of ['1つめ', '2つめ']) {
    await typeQuestion(page, question);
    await page.keyboard.press('Enter');
  }
  await expect(body(page)).toContainText('聞かれたことは「1つめ」です');
  await expect(body(page)).toContainText('聞かれたことは「2つめ」です');
  await expect.poll(async () => (await stored('相談')).split('以上です。').length).toBe(3);
  await expect(bar(page)).toHaveCount(0);
  expect(await runs()).toBe(2);
  // 返事は、それぞれの質問のすぐ下に来る。
  const texts = await lines(page).allTextContents();
  const at = (text: string) => texts.findIndex((line) => line.includes(text));
  for (const question of ['1つめ', '2つめ']) {
    expect(at(`聞かれたことは「${question}」`), texts.join('\n')).toBe(at(question) + 1);
  }

  await sync?.stop();
  await context.setOffline(true);
  // 候補から選ばず、間を空けずに書いてもよい。
  await page.keyboard.type('@AI切れている間の質問');
  await page.keyboard.press('Enter');
  await expect(bar(page)).toContainText('AIに聞いています');
  await bar(page).getByRole('button', { name: '停止' }).click();
  await expect(bar(page)).toHaveCount(0);
  await page.keyboard.type('別のことを書く');
  await context.setOffline(false);
  sync = await startSync();
  await expect.poll(() => stored('相談'), { timeout: 20_000 }).toContain('別のことを書く');
  await page.waitForTimeout(500);
  expect(await runs()).toBe(2);
  expect(problems).toEqual([]);
});

test('前からある行、写してきた行、アイコンだけの行、Shift+Enterでは、聞かない', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  await openNote(page, '問い');
  await body(page).click();
  await typeQuestion(page, 'どう思う？');
  await expect.poll(() => stored('問い')).toBe('@AI どう思う？');
  await page.reload();
  await ready(page);
  await body(page).click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+c');
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ControlOrMeta+v');
  await page.keyboard.press('Enter');
  // 返事の目印と同じアイコンを書いても、ただの飾りになる。
  await page.keyboard.type('アイコン [[AI.icon]]');
  await expect(page.locator('.asking')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await typeQuestion(page, '聞かずに書いておく');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('次の行');
  await expect
    .poll(() => stored('問い'))
    .toBe(
      [
        '@AI どう思う？',
        '@AI どう思う？',
        'アイコン [[AI.icon]]',
        '@AI 聞かずに書いておく',
        '次の行',
      ].join('\n'),
    );
  await lines(page).nth(2).locator('.ref-icon').click();
  await expect(panel(page)).toHaveCount(0);
  await expect(page.getByLabel('タイトル')).toHaveValue('問い');
  await expect(bar(page)).toHaveCount(0);
  expect(await runs()).toBe(0);

  // 前からある行でも、頼み直したければ、書き直してEnterを押す。
  await lines(page).nth(0).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' @AI');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await expect(lines(page).nth(1)).toContainText('これは代役の返事です');
  await expect(body(page)).toContainText('以上です。');
  await expect(lines(page).nth(1)).not.toContainText('参考');
  expect(await runs()).toBe(1);
  expect(problems).toEqual([]);
});

test('AIを切ったプロジェクトでは、AIに関わるものが何も出ない', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await page.goto('/projects/notes/settings');
  await expect(page.getByRole('link', { name: '自分の残高を見る' })).toBeVisible();
  await page.getByRole('button', { name: 'AIを無効にする' }).click();
  await expect(page.getByText('AIを使わない設定になっています')).toBeVisible();

  await openNote(page, '問い');
  await body(page).click();
  await page.keyboard.type('@A');
  await expect(page.getByRole('listbox').getByRole('option')).toHaveText([/^@alice/]);
  await page.keyboard.type('I どう思う？');
  await expect(page.locator('.asking')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await page.keyboard.type('次の行');
  await expect.poll(() => stored('問い')).toBe('@AI どう思う？\n次の行');
  await page.keyboard.press('Shift+Home');
  await expect(page.getByRole('button', { name: '太字' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'AIで直す' })).toHaveCount(0);
  expect(await runs()).toBe(0);
  expect(problems).toEqual([]);
});
