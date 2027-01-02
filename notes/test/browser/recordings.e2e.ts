import { rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

const RATE = 8_000;
/** 音のない録音。文字起こしは代役なので、長さだけが合っていればよい。 */
function makeRecording(seconds: number) {
  const samples = Buffer.alloc(seconds * RATE, 128);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + samples.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // モノラル
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples.length, 40);
  return {
    name: '会議.wav',
    mimeType: 'audio/wav',
    buffer: Buffer.concat([header, samples]),
  };
}

const MEETING = '2027年1月5日 14:00の会議';
const recordings = (page: Page) => page.getByRole('region', { name: '録音' });
const dialog = (page: Page) => page.getByRole('dialog');
const ask = (page: Page, name: RegExp) => recordings(page).getByRole('group', { name });

async function choose(page: Page): Promise<void> {
  await dialog(page).getByLabel('録音ファイル').setInputFiles(makeRecording(90));
  await expect(dialog(page)).toContainText('長さは1分です');
  await dialog(page).getByLabel('会議の開始日時').fill('2027-01-05T14:00');
}

async function make(page: Page): Promise<void> {
  await choose(page);
  await dialog(page).getByRole('button', { name: '議事録を作成' }).click();
  await expect(dialog(page)).toBeHidden();
}

test('録音から議事録ができ、やることが今日のノートに出る', async ({ browser }) => {
  const { page, problems } = await start(browser);
  await shortcuts(page).getByRole('button', { name: '録音から議事録' }).click();
  await expect(dialog(page)).toContainText('会議の相手へ伝えておいてください');
  await expect(dialog(page)).toContainText('の録音までです');
  await choose(page);
  await expectAccessible(page);
  await dialog(page).getByRole('button', { name: '議事録を作成' }).click();

  // まだ会議のノートがないので、日時の名前でできる。
  await expect(page.getByRole('textbox', { name: 'タイトル' })).toHaveValue(MEETING);
  await expect(recordings(page)).toContainText('画面を閉じても');
  await expect(body(page)).toContainText('公開は[[2027年1月20日]]にする', { timeout: 15_000 });
  await expect(ask(page, /期限/)).toBeVisible();
  await expectAccessible(page, '.recordings');

  // わからなかったことに答えると、本文に入る。
  const today = await dayTitle(page);
  await ask(page, /トップの写真を3枚選ぶ.*期限/)
    .getByRole('button', { name: '今日', exact: true })
    .click();
  await expect.poll(() => stored(MEETING)).toMatch(new RegExp(`3枚選ぶ.*\\[\\[${today}\\]\\]`));
  await expect(
    ask(page, /だれですか/)
      .getByRole('button')
      .first(),
  ).toHaveText('田中');
  await ask(page, /だれですか/)
    .getByRole('button', { name: 'alice' })
    .click();
  await expect.poll(() => stored(MEETING)).toMatch(/3枚選ぶ.*@alice/);
  await ask(page, /公開日の相談/)
    .getByRole('button', { name: 'この名前にする' })
    .click();
  await expect(page.getByRole('textbox', { name: 'タイトル' })).toHaveValue('公開日の相談');
  await expect(ask(page, /？$/)).toHaveCount(0);

  // 元の会話を、その場所から聞ける。名前は、ここでも付けられる。
  await recordings(page).getByRole('button', { name: '文字起こし' }).click();
  await expect(dialog(page).getByRole('listitem')).toHaveCount(6);
  await expect(dialog(page).getByRole('listitem').nth(1)).toContainText('alice');
  await dialog(page).getByRole('button', { name: '0:45から再生' }).click();
  await expect
    .poll(() =>
      dialog(page)
        .locator('audio')
        .evaluate((audio: HTMLAudioElement) => audio.currentTime),
    )
    .toBeGreaterThanOrEqual(45);
  await dialog(page).getByRole('button', { name: '話者1' }).first().click();
  await expectAccessible(page, '.transcript');
  const naming = dialog(page).getByRole('group', { name: /話者1/ });
  await naming.getByRole('button', { name: 'ほかの人' }).click();
  await naming.getByLabel('名前').fill('佐藤');
  await page.keyboard.press('Enter');
  await expect(dialog(page).getByRole('listitem').first()).toContainText('佐藤');
  await dialog(page).getByRole('button', { name: '閉じる' }).click();
  // 参加者でない人のやることは、四角のない行になる。
  await expect.poll(() => stored('公開日の相談')).toContain('佐藤：見積もりを送る');
  await expect(body(page).getByRole('checkbox')).toHaveCount(1);

  await page.getByRole('link', { name: 'Notes', exact: true }).click();
  await shortcuts(page).getByRole('link', { name: '今日' }).click();
  await expect(page.getByRole('complementary', { name: 'やること' })).toContainText(
    'トップの写真を3枚選ぶ',
    { timeout: 10_000 },
  );
  expect(problems).toEqual([]);
});

test('書いてあるメモの下に足し、送れなければ送り直せて、録音はいつでも消せる', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  await openNote(page, '定例');
  await body(page).click();
  await page.keyboard.type('自分のメモ');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/録音');
  await page.keyboard.press('Enter');
  await page.route('**/api/local-files/**', (route) => route.abort());
  await make(page);
  await expect(recordings(page)).toContainText('送信できませんでした');
  await page.unroute('**/api/local-files/**');
  await recordings(page).getByRole('button', { name: '再送信' }).click();

  await recordings(page).getByRole('button', { name: 'キャンセル' }).click();
  await expect(recordings(page)).toContainText('キャンセルしました');
  await recordings(page).getByRole('button', { name: 'もう一度作成' }).click();
  await expect.poll(() => stored('定例'), { timeout: 15_000 }).toContain('決まったこと');
  expect(await stored('定例')).toMatch(/^自分のメモ\n/);

  // 参加者は聞けるが、消せるのは、録音した人とプロジェクトの所有者だけ。
  const guest = await invite(browser, page);
  await openNote(guest.page, '定例');
  await expect(recordings(guest.page).getByRole('button', { name: '文字起こし' })).toBeVisible();
  await expect(recordings(guest.page).getByLabel('録音の操作')).toHaveCount(0);

  await openNote(page, '定例');
  const erase = async (name: string) => {
    await recordings(page).getByLabel('録音の操作').click();
    await recordings(page).getByRole('button', { name }).click();
    await dialog(page).getByRole('button', { name: '削除' }).click();
  };
  await erase('音声だけを削除');
  await expect(recordings(page)).toContainText('音声は削除済み');
  await recordings(page).getByRole('button', { name: '文字起こし' }).click();
  await expect(dialog(page)).toContainText('公開は20日にします');
  await expect(dialog(page).locator('audio')).toHaveCount(0);
  await dialog(page).getByRole('button', { name: '閉じる' }).click();
  await erase('録音と文字起こしを削除');
  await expect(recordings(page)).toHaveCount(0);
  await expect(body(page)).toContainText('決まったこと');
  expect([...problems, ...guest.problems]).toEqual([]);
});

test('200MBを超える録画は、Brainoid Plusの人なら使える', async ({ browser }) => {
  const { page, problems } = await start(browser);
  const path = join(tmpdir(), `brainoid-e2e-${process.pid}.mp4`);
  await writeFile(path, '');
  await truncate(path, 1.5 * 1024 ** 3);
  const open = async () => {
    await page.getByRole('button', { name: '録音から議事録' }).click();
    await dialog(page).getByLabel('録音ファイル').setInputFiles(path);
    await dialog(page).getByLabel('録音の長さ（分）').fill('10');
  };
  try {
    await open();
    await expect(dialog(page).getByRole('alert')).toContainText(
      'ファイルが大きすぎます（1.5GB）。200MBまでです。',
    );
    await expect(
      dialog(page).getByRole('link', { name: 'Brainoid Plusなら2GBまで' }),
    ).toHaveAttribute('href', '/account#plus');
    await expect(dialog(page).getByRole('button', { name: '議事録を作成' })).toBeDisabled();
    await expectAccessible(page);

    await query("update account.accounts set plus_until = now() + interval '1 day'");
    await page.reload();
    await open();
    await expect(dialog(page).getByRole('button', { name: '議事録を作成' })).toBeEnabled();
    await expect(dialog(page).getByRole('alert')).toHaveCount(0);
  } finally {
    await rm(path, { force: true });
  }
  expect(problems).toEqual([]);
});
