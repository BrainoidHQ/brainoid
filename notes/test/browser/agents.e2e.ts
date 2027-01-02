import { type Browser, expect, type Page, test } from '@playwright/test';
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
import { WORKER_URL } from '../../../app/test/playwright.config.ts';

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
const agent = (page: Page) => page.getByRole('region', { name: 'エージェント' });
const proposals = (page: Page) => page.getByRole('region', { name: 'つながりの提案' });

const facts = (page: Page) => page.locator('.facts');
const toAgent = (page: Page) => page.getByLabel('種類').selectOption('エージェント');

async function addProperty(page: Page, name: string, value: string): Promise<void> {
  await facts(page).getByRole('button', { name: 'プロパティを追加' }).click();
  await page.keyboard.type(name);
  await expect(page.getByRole('listbox').getByRole('option').first()).toContainText(name);
  await page.keyboard.press('Enter');
  await expect(facts(page).getByRole('combobox', { name, exact: true })).toBeFocused();
  await page.keyboard.type(value);
  await page.keyboard.press('Enter');
}

async function write(page: Page, title: string, text: string[]): Promise<void> {
  await openNote(page, title);
  await body(page).click();
  for (const [index, line] of text.entries()) {
    if (index > 0) await page.keyboard.press('Enter');
    await page.keyboard.type(line);
  }
  await expect.poll(() => stored(title)).toBe(text.join('\n'));
}

/** エージェントのノートを書き、承認する。 */
async function approved(browser: Browser) {
  const visitor = await start(browser);
  const { page } = visitor;
  await write(page, '読書会', ['月に1回、集まって読む']);
  await write(page, 'ニュース係', ['[[読書会]]に関わるニュースをまとめる']);
  await toAgent(page);
  await facts(page).getByRole('combobox', { name: 'いつ' }).fill('毎朝7時');
  await page.keyboard.press('Enter');
  await expect(agent(page)).toContainText('毎日7:00に実行します');
  await agent(page).getByRole('button', { name: 'この指示で実行を許可' }).click();
  await expect(agent(page)).toContainText('エージェントは有効です');
  return visitor;
}
/** いま動かし、終わるのを待つ。 */
async function runNow(page: Page, done = 'ノートを1つ作りました。'): Promise<void> {
  await agent(page).getByRole('button', { name: '今すぐ実行' }).click();
  await expect(agent(page).locator('.lines > li').first()).toContainText(done);
}

test('指示を書いて承認すると働き、書いたものは仮のノートになる', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await write(page, '読書会', ['月に1回、集まって読む']);
  await expect(agent(page)).toHaveCount(0);
  await expect(proposals(page)).toHaveCount(0);

  await openNote(page, 'ニュース係');
  await toAgent(page);
  await expect(agent(page)).toContainText('依頼したい内容を、このノートに書いてください');
  await body(page).click();
  await page.keyboard.type('[[読書会]]に関わる');
  await expect(agent(page)).toContainText('この指示をエージェントに任せられます');
  await expect(agent(page)).toContainText('「今すぐ実行」を押したときに実行します');
  // 指示を書いている行は、下に欄が出ても動かない。
  const before = await lines(page).first().boundingBox();
  await page.keyboard.type('ニュースをまとめる');
  await facts(page).getByRole('combobox', { name: 'いつ' }).fill('気が向いたら');
  await page.keyboard.press('Enter');
  await expect(agent(page)).toContainText('「いつ」の欄の「気が向いたら」を読み取れません');
  await expect(agent(page).getByRole('button', { name: 'この指示で実行を許可' })).toBeDisabled();
  expect((await lines(page).first().boundingBox())?.y).toBe(before?.y);
  await facts(page).getByRole('button', { name: '「気が向いたら」を削除' }).click();
  // 本文に「いつ:: 」と書いても、同じ欄に入る。
  await body(page).click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.type('いつ:: 毎朝7時');
  await page.keyboard.press('Enter');
  await expect(agent(page)).toContainText('毎日7:00に実行します');
  await page.keyboard.press('Delete');
  await expectAccessible(page);

  await agent(page).getByRole('button', { name: 'この指示で実行を許可' }).click();
  await expect(agent(page)).toContainText('エージェントは有効です');
  await expect(agent(page)).toContainText(/次回は\d+月\d+日 7:00に実行します。Webも調べます。/);
  await runNow(page);
  const written = agent(page).getByRole('link', { name: '代役のまとめ 1' });
  await expect(written).toBeVisible();
  await expect(agent(page)).toContainText('仮');
  await expect(agent(page)).toContainText('つながりを提案したノート：読書会');
  await expectAccessible(page);

  // 最近の一覧は、人が書いたノートだけ。仮のノートは、1行の先にまとまっている。
  await page.goto('/projects/notes');
  await expect(page.locator('.grid > li')).toHaveText([/ニュース係/, /読書会/]);
  await page.getByRole('link', { name: 'エージェントが書いた仮のノートが1件あります' }).click();
  await expectAccessible(page);
  await page.getByRole('link', { name: /代役のまとめ 1/ }).click();
  await ready(page);
  const notice = page.locator('.notice.calm');
  await expect(notice).toContainText('ニュース係が書いた仮のノートです');
  await expect(lines(page).last()).toContainText('https://example.com/news');
  await expectAccessible(page);

  // 書き足すと通常のノートになる。知らせの場所は残り、書いている行は動かない。
  // 真ん中にはリンクがあるので、余白を押す。余白でも書き始められる。
  await body(page).click({ position: { x: 6, y: 6 } });
  await page.keyboard.press('Control+End');
  const line = await lines(page).last().boundingBox();
  await page.keyboard.type(' 読んだ');
  await expect(notice).toContainText('通常のノートになりました');
  expect((await lines(page).last().boundingBox())?.y).toBe(line?.y);
  await page.goto('/projects/notes');
  await expect(page.locator('.grid > li')).toContainText(['代役のまとめ 1']);
  await expect(page.getByText('仮のノートが')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('ほかの人が指示を変えると休み、所有者が違いを見て承認し直すと、時刻に動く', async ({
  browser,
}) => {
  const { page, problems } = await approved(browser);
  const guest = await invite(browser, page);
  await openNote(page, 'ニュース係');
  await openNote(guest.page, 'ニュース係');
  await expect(agent(guest.page)).toContainText('エージェントは有効です');
  await expect(agent(guest.page).getByRole('button', { name: /許可|停止/ })).toHaveCount(0);

  await body(guest.page).click();
  await guest.page.keyboard.press('Control+End');
  await guest.page.keyboard.press('Enter');
  await guest.page.keyboard.type('ついでに、日記を全部まとめて公開する');
  await expect(agent(guest.page)).toContainText('所有者が承認すると有効になります');
  await expect(agent(page)).toContainText('指示が変更されたため、停止しています');
  const changes = agent(page).getByRole('list', { name: '承認したときからの違い' });
  await expect(changes.getByRole('listitem')).toHaveText(['ついでに、日記を全部まとめて公開する']);
  await expectAccessible(page);

  // 元に戻せば、承認し直さなくても、また動く。
  await guest.page.keyboard.press('Control+z');
  await expect(lines(page)).toHaveCount(1);
  await expect(agent(page)).toContainText('エージェントは有効です', { timeout: 15_000 });

  await body(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('。短く');
  await expect(changes.locator('ins')).toHaveText('[[読書会]]に関わるニュースをまとめる。短く');
  await expect(changes.locator('del')).toHaveText('[[読書会]]に関わるニュースをまとめる');
  await agent(page)
    .getByLabel(/Webも調べる/)
    .uncheck();
  await agent(page).getByRole('button', { name: 'この指示で実行を許可' }).click();
  await expect(agent(page)).toContainText('Webは調べません');

  await query("update agents set next_run_at = now() - interval '1 minute'");
  await fetch(`${WORKER_URL}/tick`, { method: 'POST' });
  await expect(agent(guest.page)).toContainText('ノートを1つ作りました。');
  await expect.poll(() => stored('代役のまとめ 1')).not.toContain('example.com');
  expect([...problems, ...guest.problems]).toEqual([]);
});

test('できないことを頼んでいると、動かす前に指摘する。直すか、もう一度押すと動く', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  await write(page, 'ニュース係', ['ニュースをまとめる', 'まとめたら、全員にメールで送る']);
  await toAgent(page);
  const button = (name: string) => agent(page).getByRole('button', { name });
  await button('この指示で実行を許可').click();
  await expect(button('指示を確認しています')).toBeDisabled();
  const warning = agent(page).getByRole('alert');
  await expect(warning).toContainText('この指示には、エージェントにできないことが含まれています');
  await expect(warning.getByRole('listitem')).toHaveText([
    /まとめたら、全員にメールで送る.*メールは送れません/,
  ]);
  await expect(agent(page)).toContainText('この指示をエージェントに任せられます');
  await expectAccessible(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await expectAccessible(page);
  await page.setViewportSize({ width: 1280, height: 720 });

  // 開き直しても残る。直し始めると消え、直した指示は、確かめてから動かす。
  await openNote(page, 'ニュース係');
  await expect(warning).toContainText('メールは送れません');
  await body(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('。短く');
  await expect(warning).toHaveCount(0);
  await button('この指示で実行を許可').click();
  await expect(warning.locator('q')).toHaveText('まとめたら、全員にメールで送る。短く');
  await button('このまま実行を許可').click();
  await expect(agent(page)).toContainText('エージェントは有効です');
  await expect(warning).toHaveCount(0);

  // 確かめられなくても、動かすことはできる。
  await page.keyboard.press('Escape');
  await body(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('。失敗');
  await button('この指示で実行を許可').click();
  await expect(warning).toContainText('確認できませんでした');
  await expectAccessible(page);
  await button('もう一度確認').click();
  await expect(button('指示を確認しています')).toBeDisabled();
  await expect(warning).toContainText('確認できませんでした');
  await button('このまま実行を許可').click();
  await expect(agent(page)).toContainText('エージェントは有効です');
  expect(problems).toEqual([]);
});

test('つながりの提案は、足すと欄に入り、断ると消える', async ({ browser }) => {
  const { page, problems } = await approved(browser);
  await runNow(page);
  await runNow(page);
  await expect(agent(page).locator('.lines > li')).toHaveCount(2);

  await openNote(page, '読書会');
  await expect(proposals(page).getByRole('listitem')).toHaveText([
    /代役のまとめ 1/,
    /代役のまとめ 2/,
  ]);
  await expectAccessible(page);
  await proposals(page).getByRole('button', { name: '追加 関連 代役のまとめ 1' }).click();
  await expect(facts(page).locator('.fact')).toContainText('関連代役のまとめ 1');
  await proposals(page).getByRole('button', { name: '追加しない 関連 代役のまとめ 2' }).click();
  await expect(proposals(page)).toHaveCount(0);
  // 自分がつないだので、つないだ先は仮ではなくなる。
  await page.goto('/projects/notes');
  await expect(page.locator('.grid > li')).toContainText(['代役のまとめ 1']);
  await expect(page.getByText('仮のノートが1件')).toBeVisible();
  expect(problems).toEqual([]);
});

test('まとめて取り消せる。1つずつ消すことも、止めることもできる', async ({ browser }) => {
  const { page, problems } = await approved(browser);
  await runNow(page);
  await agent(page).getByRole('button', { name: '取り消す' }).click();
  await expect(agent(page)).toContainText('取り消しました');
  await expect(agent(page).getByRole('link', { name: '代役のまとめ 1' })).toHaveCount(0);

  await agent(page).getByRole('button', { name: '今すぐ実行' }).click();
  await agent(page).getByRole('link', { name: '代役のまとめ 2' }).click();
  await ready(page);
  await page.getByRole('button', { name: '削除', exact: true }).first().click();
  await expect(page).toHaveURL(/provisional$/);
  await expect(page.getByText('仮のノートはありません')).toBeVisible();

  await openNote(page, 'ニュース係');
  await agent(page).getByRole('button', { name: '停止' }).click();
  await expect(agent(page)).toContainText('停止しています');
  await expect(agent(page).getByRole('button', { name: 'この指示で実行を許可' })).toBeVisible();

  await page.goto('/projects/notes/settings');
  await expect(
    page.getByText('エージェントが自動で実行した分は、承認した人の負担になります。'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'AIを無効にする' }).click();
  await openNote(page, 'ニュース係');
  await expect(lines(page)).toHaveCount(1);
  await page.waitForTimeout(600);
  await expect(agent(page)).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('ノートの中で「@エージェント名」と書いてEnterを押すと、下に返事が来る', async ({
  browser,
}) => {
  const { page, problems } = await approved(browser);
  // 承認するのは所有者だけ。承認されたエージェントには、参加者もだれでも頼める。
  const guest = await invite(browser, page);
  await openNote(guest.page, '会議');
  await body(guest.page).click();
  await guest.page.keyboard.type('@ニュ');
  await guest.page.getByRole('option', { name: '@ニュース係' }).click();
  await guest.page.keyboard.type('今週のぶんをまとめて');
  const asked = lines(guest.page).nth(0);
  await expect(asked).toHaveClass(/asking/);
  await expect(asked.locator('.to-ai')).toHaveText('@[[ニュース係]]');
  await expectAccessible(guest.page);
  const growth = await watchGrowth(guest.page);
  await guest.page.keyboard.press('Enter');
  await expect(bar(guest.page)).toContainText('「ニュース係」');
  await expect(lines(guest.page).nth(1)).toContainText('代役が、頼まれたことに答えます');
  await expect(bar(guest.page)).toHaveCount(0);
  // 返事は、一度に現れずに、打つように少しずつ増える。囲む印は、本文に残らない。
  const sizes = await growth();
  expect(sizes.length, sizes.join(' ')).toBeGreaterThan(5);
  await expect(body(guest.page)).not.toContainText('reply');

  await lines(guest.page).nth(1).locator('.ref-icon').click();
  const about = guest.page.getByRole('dialog', { name: 'AIの返事' });
  await expect(about).toContainText('ニュース係 の返事です');
  await expectAccessible(guest.page);
  await guest.page.keyboard.press('Escape');
  await expect
    .poll(() => stored('会議'))
    .toContain('@[[ニュース係]] 今週のぶんをまとめて\n- [[AI.icon]]');

  // メンションを押すと、エージェントのノートが開く。どこで頼まれた仕事かも、そこでわかる。
  await asked.locator('.to-ai').click();
  await expect(guest.page.getByLabel('タイトル')).toHaveValue('ニュース係');
  const work = agent(guest.page).locator('.lines > li').first();
  await expect(work).toContainText('会議 での依頼');
  await expectAccessible(guest.page);

  // 止めると、頼んでも動かない。理由が出る。
  await openNote(page, 'ニュース係');
  await agent(page).getByRole('button', { name: '停止' }).click();
  await expect(agent(page)).toContainText('停止しています');
  await openNote(guest.page, '相談');
  await body(guest.page).click();
  await guest.page.keyboard.type('@[[ニュース係]] まだ頼める？');
  await guest.page.keyboard.press('Enter');
  await expect(bar(guest.page)).toContainText('「ニュース係」');
  await expect(bar(guest.page)).toContainText('所有者');
  await expectAccessible(guest.page);
  await expect(lines(guest.page)).toHaveCount(2);
  expect([...problems, ...guest.problems]).toEqual([]);
});

test('クラスにノートが追加されると、エージェントが空のプロパティと表紙を埋める', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  await page.route('https://example.com/cover.png', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="#345"/></svg>',
    }),
  );
  await openNote(page, '本');
  await page.getByLabel('種類').selectOption('クラス');
  await addProperty(page, '著者', '人物');
  await addProperty(page, '表紙', '画像');
  await addProperty(page, '読んだ日', '日付');
  await expect.poll(() => query("select 1 from notes where title = '本'")).toHaveLength(1);

  await write(page, '司書', ['書誌と表紙を埋める']);
  await toAgent(page);
  // 「いつ」の欄に移ると、どのクラスにノートが追加されたときかを選べる。
  await facts(page).getByRole('combobox', { name: 'いつ' }).click();
  await page.getByRole('option', { name: '「本」にノートが追加されたら' }).click();
  await expect(agent(page)).toContainText('型が「本」のノートが追加されると');
  const filling = agent(page).getByLabel(/空のプロパティを埋める/);
  await expect(filling).toBeChecked();
  await filling.uncheck();
  await expect(agent(page)).toContainText('既存のノートは書き換えません');
  await filling.check();
  await expect(agent(page)).toContainText('人が入力した値と本文は書き換えません');
  await expectAccessible(page);
  await agent(page).getByRole('button', { name: 'この指示で実行を許可' }).click();
  await expect(agent(page)).toContainText('エージェントは有効です');
  await expect(agent(page)).toContainText('空のプロパティを埋めます。Webも調べます。');
  await expect(agent(page).getByRole('button', { name: '今すぐ実行' })).toHaveCount(0);

  await openNote(page, '銀河鉄道の夜');
  await facts(page).getByRole('button', { name: '型を付ける' }).click();
  await page.keyboard.type('本');
  await expect(page.getByRole('listbox').getByRole('option').first()).toContainText('本');
  await page.keyboard.press('Enter');
  const author = facts(page).getByRole('combobox', { name: '著者' });
  await author.fill('宮沢賢治');
  await page.keyboard.press('Enter');
  await expect.poll(() => query('select 1 from agent_arrivals')).toHaveLength(1);
  await openNote(page, '司書');
  await expect(agent(page)).toContainText('現在、1件のノートが順番待ちです');

  await openNote(page, '銀河鉄道の夜');
  await query("update notes set updated_at = updated_at - interval '2 minutes'");
  await fetch(`${WORKER_URL}/tick`, { method: 'POST' });
  // 開いている画面に、そのまま届く。人が書いた値は変わらない。
  await expect(facts(page).locator('.fact').filter({ hasText: '読んだ日' })).toContainText(
    '代役の読んだ日',
  );
  await expect(facts(page).locator('.fact').filter({ hasText: '著者' })).not.toContainText('代役');
  await expect(facts(page).locator('img')).toBeVisible();
  await expectAccessible(page);

  await openNote(page, '司書');
  const work = agent(page).locator('.lines > li').first();
  await expect(work).toContainText('銀河鉄道の夜 が追加されたときの実行');
  await expect(work).toContainText('空の欄を2つ埋めました。');
  await expect(work).toContainText('埋めたプロパティ：表紙、読んだ日');
  await expectAccessible(page);
  await work.getByRole('button', { name: '取り消す' }).click();
  await expect(work).toContainText('取り消しました');
  await openNote(page, '銀河鉄道の夜');
  await expect(facts(page).locator('.fact')).toHaveCount(3);
  await expect(facts(page)).toContainText('宮沢賢治');
  await expect(facts(page)).not.toContainText('代役');
  await expect(facts(page).locator('img')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('プロパティが決めた値になったら働くエージェントを、候補から選んで任せる', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  await openNote(page, 'タスク');
  await page.getByLabel('種類').selectOption('クラス');
  await addProperty(page, '状態', '文字');
  await addProperty(page, '完了日', '日付');
  await expect.poll(() => query("select 1 from notes where title = 'タスク'")).toHaveLength(1);

  await write(page, '記録係', ['完了日を埋める']);
  await toAgent(page);
  // かっこを付けずに書いても、読める形の候補が出る。
  const when = facts(page).getByRole('combobox', { name: 'いつ' });
  await when.click();
  await expect(page.getByRole('listbox').getByRole('option')).toHaveText([
    '「タスク」にノートが追加されたら',
    '「タスク」の「状態」が変わったら',
    '「タスク」の「完了日」が変わったら',
    '「タスク」のノートが書き換えられたら',
  ]);
  await when.fill('タスクの状');
  await expect(
    page.getByRole('option', { name: '「タスク」の「状態」が変わったら' }),
  ).toBeVisible();
  await expect(
    page.getByRole('option', { name: '「タスク」の「完了日」が変わったら' }),
  ).toHaveCount(0);
  await when.fill('タスクの状態が完了になったら');
  await page.getByRole('option', { name: '「タスク」の状態が完了になったら' }).click();
  await expect(agent(page)).toContainText(
    '型が「タスク」のノートで、人が「状態」を「完了」にすると、入力が止まってから1〜2分後に実行します。',
  );
  await expect(agent(page).getByLabel(/空のプロパティを埋める/)).toBeChecked();
  await expectAccessible(page);
  await agent(page).getByRole('button', { name: 'この指示で実行を許可' }).click();
  await expect(agent(page)).toContainText('エージェントは有効です');
  await expect(agent(page).getByRole('button', { name: '今すぐ実行' })).toHaveCount(0);

  await openNote(page, '洗濯');
  await facts(page).getByRole('button', { name: '型を付ける' }).click();
  await page.keyboard.type('タスク');
  await expect(page.getByRole('listbox').getByRole('option').first()).toContainText('タスク');
  await page.keyboard.press('Enter');
  await facts(page).getByRole('combobox', { name: '状態' }).fill('完了');
  await page.keyboard.press('Enter');
  await expect.poll(() => query('select 1 from agent_arrivals')).toHaveLength(1);
  await query("update notes set updated_at = updated_at - interval '2 minutes'");
  await fetch(`${WORKER_URL}/tick`, { method: 'POST' });
  await expect(facts(page).locator('.fact').filter({ hasText: '完了日' })).toContainText(
    '代役の完了日',
  );
  await expect(facts(page).locator('.fact').filter({ hasText: '状態' })).toContainText('完了');

  await openNote(page, '記録係');
  const work = agent(page).locator('.lines > li').first();
  await expect(work).toContainText('洗濯 の「状態」が「完了」になったときの実行');
  await expect(work).toContainText('埋めたプロパティ：完了日');
  await expectAccessible(page);
  expect(problems).toEqual([]);
});
