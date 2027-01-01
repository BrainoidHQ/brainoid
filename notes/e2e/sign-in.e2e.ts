import { type Browser, expect, type Page, test } from '@playwright/test';
import { ACCOUNT_URL, AUTH_ACCOUNTS_URL } from './playwright.config.ts';
import {
  body,
  entrance,
  expectAccessible,
  openAs,
  openNote,
  openSignIn,
  query,
  ready,
  resetDatabase,
  type Sync,
  signIn,
  start,
  startSync,
  type Visitor,
} from './tools.ts';

type Service = 'google' | 'github';

let sync: Sync;
test.beforeAll(async () => {
  sync = await startSync();
});
test.afterAll(() => sync.stop());
test.beforeEach(async () => {
  await resetDatabase();
  // だれがどの方法で入ったかも、忘れてもらう。
  await fetch(AUTH_ACCOUNTS_URL, { method: 'DELETE' });
});

async function signInWith(page: Page, service: Service, email: string): Promise<void> {
  await openSignIn(page);
  await page.getByLabel('サービス').selectOption(service);
  await signIn(page, email);
}

async function signOut(page: Page): Promise<void> {
  await page.goto('/account');
  await page.getByRole('button', { name: 'ログアウト', exact: true }).click();
  await expect(page.getByLabel('開発用のメールアドレス')).toBeVisible();
}

/** aliceのプロジェクトに、GitHubでログインした友達が入る。 */
async function joinWithGitHub(browser: Browser, host: Page): Promise<Visitor> {
  await host.goto('/projects/notes/settings');
  await host.getByRole('button', { name: '招待リンクを作る' }).click();
  const link = await host.getByLabel('このリンクを送ってください').inputValue();
  const guest = await openAs(browser);
  await guest.page.goto(link);
  await signInWith(guest.page, 'github', 'hana@example.com');
  await expect(guest.page.getByText('hana（GitHub）で参加します。')).toBeVisible();
  await guest.page.getByRole('button', { name: '参加する' }).click();
  await expect(guest.page).toHaveURL(/\/projects\/notes$/);
  return guest;
}

test('確かめられていないメールアドレスでは、招待なしで入れない。本人は、あとからでも入れる', async ({
  browser,
}) => {
  const { page: other, problems } = await openAs(browser);
  await other.goto('/');
  await signInWith(other, 'github', 'alice@example.com');
  await expect(other.getByRole('heading', { level: 1 })).toHaveText('招待が必要です');
  await expect(other.getByText('前と同じ方法でログインし直してください')).toBeVisible();
  await expectAccessible(other);
  expect(await query('select 1 from users')).toEqual([]);

  const { page: alice, problems: aliceProblems } = await start(browser);
  await alice.goto('/admin');
  await expect(alice.getByRole('heading', { level: 1 })).toHaveText('管理画面');
  expect([...problems, ...aliceProblems]).toEqual([]);
});

test('GitHubでログインした人も、招待を受けて使い始め、退会できる', async ({ browser }) => {
  const { page: alice, problems: aliceProblems } = await start(browser);
  const { page: hana, problems: hanaProblems } = await joinWithGitHub(browser, alice);
  expect(await query('select display_name, email from users order by display_name')).toEqual([
    { display_name: 'alice', email: 'alice@example.com' },
    { display_name: 'hana', email: null },
  ]);

  // 所有者には、確かめられていないことがわかる。
  await alice.reload();
  const line = alice.getByRole('listitem').filter({ hasText: 'hana' });
  await expect(line).toContainText('確かめられたメールアドレスなし');
  await expectAccessible(alice);

  // 名前は、ログインに使ったサービスのものから変えられる。
  await hana.getByRole('link', { name: 'アカウント' }).click();
  await hana.getByLabel('名前', { exact: true }).fill('はな');
  await hana.getByRole('button', { name: '名前と写真を保存' }).click();
  await expect(hana.getByText('名前と写真を保存しました')).toBeVisible();
  await expectAccessible(hana);
  await alice.reload();
  await expect(alice.getByRole('listitem').filter({ hasText: 'はな' })).toBeVisible();

  await hana.getByRole('button', { name: '退会する' }).click();
  await hana.getByRole('dialog').getByRole('button', { name: 'ログインし直して退会' }).click();
  await expect(hana.getByRole('status').filter({ hasText: '退会しました' })).toBeVisible();
  expect(await query('select display_name from users')).toEqual([{ display_name: 'alice' }]);
  expect([...aliceProblems, ...hanaProblems]).toEqual([]);
});

test('同じメールアドレスの別のサービスは、前の方法でログインするとつながる。あとから足し引きもできる', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  await signOut(page);
  await page.goto('/');
  await signInWith(page, 'github', 'alice@example.com');
  await expect(page.getByRole('alert')).toContainText('前に別の方法でログインしています');
  await expectAccessible(page);
  await signInWith(page, 'google', 'alice@example.com');
  await expect(page.getByRole('link', { name: /^Notes/ })).toBeVisible();

  // 次からは、GitHubでも同じアカウントに入れる。
  await signOut(page);
  await page.goto('/');
  await signInWith(page, 'github', 'alice@example.com');
  await expect(page.getByRole('link', { name: /^Notes/ })).toBeVisible();
  expect(await query('select email from users')).toEqual([{ email: 'alice@example.com' }]);

  await page.getByRole('link', { name: 'アカウント' }).click();
  await expectAccessible(page);
  // 置きっぱなしの画面からは、変えられない。
  await page.getByRole('button', { name: 'ログインし直して変える' }).click();
  await page.getByRole('button', { name: 'GitHubを外す' }).click();
  await expect(page.getByText('GitHubでは、ログインできなくなりました')).toBeVisible();
  // 最後の1つは、外せない。
  await expect(page.getByRole('button', { name: 'を外す' })).toHaveCount(0);
  await page.getByRole('button', { name: 'GitHubを足す' }).click();
  await expect(page.getByText('GitHubでもログインできます')).toBeVisible();
  expect(problems).toEqual([]);
});

test('Accountで端末をログアウトさせると、開いているノートもすぐに閉じる。1か所でのログアウトは、どの製品にも効く', async ({
  browser,
}) => {
  const { page, context, problems } = await start(browser);
  await openNote(page, '会議');
  const { page: lost, problems: lostProblems } = await openAs(browser);
  await lost.goto('/projects/notes/notes/会議');
  await signIn(lost, 'alice@example.com');
  // ログインが済むと、開こうとしたノートに戻る。
  await expect(lost).toHaveURL(/\/projects\/notes\/notes\/[^/]+$/);
  await ready(lost);

  const account = await context.newPage();
  await account.goto('/account');
  await expect(account).toHaveURL(new RegExp(`^${ACCOUNT_URL}/`));
  await expect(account.getByText('いま使っている端末')).toBeVisible();
  await expectAccessible(account);
  await account.getByRole('button', { name: /をログアウト$/ }).click();
  await expect(account.getByRole('button', { name: /をログアウト$/ })).toHaveCount(0);
  await expect(entrance(lost)).toBeVisible();

  await ready(page);
  await account.getByRole('button', { name: 'ログアウト', exact: true }).click();
  await expect(entrance(page)).toBeVisible();
  await expect(body(page)).toHaveCount(0);
  expect([...problems, ...lostProblems]).toEqual([]);
});

test('Accountから始めても、どちらの製品もログインした状態になる', async ({ browser }) => {
  const { page, context, problems } = await openAs(browser);
  await page.goto(ACCOUNT_URL);
  await expect(page).toHaveTitle('ログイン | Brainoid Account');
  await expectAccessible(page);
  await signIn(page, 'alice@example.com');
  await page.getByRole('button', { name: '同意して使う' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('アカウント');
  await page.getByRole('link', { name: 'Brainoid Notesを開く' }).click();
  await expect(page.getByLabel('新しいプロジェクトの名前')).toBeVisible();

  // cookieは、画面のプログラムからは読めず、製品の間でも分かれている。
  expect(await page.evaluate(() => document.cookie)).toBe('');
  const cookies = await context.cookies();
  expect(new Set(cookies.map(({ value }) => value)).size).toBe(cookies.length);
  expect(cookies.every(({ httpOnly, sameSite }) => httpOnly && sameSite === 'Lax')).toBe(true);
  expect(problems).toEqual([]);
});
