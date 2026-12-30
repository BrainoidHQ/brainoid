import { expect, test } from '@playwright/test';
import { TERMS } from './playwright.config.ts';
import {
  expectAccessible,
  invite,
  openAs,
  query,
  ready,
  register,
  resetDatabase,
  signIn,
  start,
  startSync,
} from './tools.ts';

let stopSync: () => Promise<void>;
test.beforeAll(async () => {
  ({ stop: stopSync } = await startSync());
});
test.afterAll(() => stopSync());
test.beforeEach(resetDatabase);

test('プロジェクトを書いて作り、友達を招待し、一緒に使う', async ({ browser }) => {
  const { page: alice, problems: aliceProblems } = await openAs(browser);
  await alice.goto('/');
  await expect(alice.getByLabel('開発用のメールアドレス')).toBeVisible();
  await expectAccessible(alice);
  await register(alice, 'alice@example.com');

  // 開いたらすぐ書ける。名前を書いてEnterだけで作れる。
  await expect(alice.getByLabel('新しいプロジェクトの名前')).toBeFocused();
  await expectAccessible(alice);
  await alice.keyboard.type('読書メモ');
  await alice.keyboard.press('Enter');
  await expect(alice.getByRole('heading', { level: 1 })).toHaveText('読書メモ');
  await expectAccessible(alice);

  await alice.getByRole('link', { name: '設定' }).click();
  await alice.getByRole('button', { name: '招待リンクを作る' }).click();
  const link = await alice.getByLabel('このリンクを送ってください').inputValue();
  expect(link).toMatch(/\/invite#[\w-]{43}$/);
  await expectAccessible(alice);

  const { page: bob, problems: bobProblems } = await openAs(browser);
  await bob.goto(link);
  await expect(bob.getByRole('heading', { level: 1 })).toHaveText('読書メモ');
  await expect(bob.getByText('aliceさんが、このプロジェクトに招待しています。')).toBeVisible();
  await signIn(bob, 'bob@example.com');
  await expect(
    bob.getByText('利用規約とプライバシーポリシーに同意したことになります'),
  ).toBeVisible();
  await expect(bob.getByText('18歳以上の人だけが使えます')).toBeVisible();
  await expectAccessible(bob);
  await bob.getByRole('button', { name: '参加する' }).click();
  await bob.getByRole('link', { name: '設定' }).click();
  await expect(bob.getByRole('listitem').filter({ hasText: 'alice' })).toContainText('所有者');
  await expect(bob.getByText('alice@example.com')).toHaveCount(0);
  await expect(bob.getByRole('heading', { name: '招待リンク' })).toHaveCount(0);

  await alice.reload();
  await expect(alice.getByText('1人が参加しました')).toBeVisible();
  await alice.getByRole('button', { name: 'bobを所有者にする' }).click();
  await expect(alice.getByRole('listitem').filter({ hasText: 'bob' })).toContainText('所有者');
  await bob.reload();
  await expect(bob.getByRole('heading', { name: '招待リンク' })).toBeVisible();

  expect([...aliceProblems, ...bobProblems]).toEqual([]);
});

test('ほかの画面のURLと同じ名前の、プロジェクトもノートも、そのまま開ける', async ({ browser }) => {
  const { page, problems } = await openAs(browser);
  await page.goto('/');
  await register(page, 'alice@example.com');
  await page.getByLabel('新しいプロジェクトの名前').fill('Admin');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL('/projects/admin');
  await page.goto('/projects/admin/notes/settings');
  await ready(page);
  await expect(page.getByLabel('タイトル')).toHaveValue('settings');
  await page.goto('/projects/admin/settings');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('設定');
  // URLの後ろを削って開いても、行き止まりにしない。
  await page.goto('/projects/admin/notes');
  await expect(page).toHaveURL('/projects/admin');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Admin');
  expect(problems).toEqual([]);
});

test('URLの名前を変え、削除し、元に戻す', async ({ browser }) => {
  const { page, problems } = await openAs(browser);
  await page.goto('/');
  await register(page, 'alice@example.com');
  await page.getByLabel('新しいプロジェクトの名前').fill('My Notes');
  await page.getByRole('button', { name: '作る' }).click();
  await expect(page).toHaveURL(/\/projects\/my-notes$/);
  await page.getByRole('link', { name: '設定' }).click();
  await expect(page).toHaveURL(/\/projects\/my-notes\/settings$/);

  await page.getByLabel('URLの名前').fill('API');
  await page.getByRole('button', { name: '変更を保存' }).click();
  await expect(page.getByRole('alert')).toContainText('半角の英小文字');
  await page.getByLabel('URLの名前').fill('notes');
  await page.getByRole('button', { name: '変更を保存' }).click();
  await expect(page).toHaveURL(/\/projects\/notes\/settings$/);

  // 前に人へ渡したURLからも、開いた続きのまま、今のURLに着く。
  await page.goto('/projects/my-notes?q=最初');
  await expect(page).toHaveURL(/\/projects\/notes\?q=/);
  await page.goto('/projects/my-notes/notes/新しいこと');
  await expect(page).toHaveURL(/\/projects\/notes\/notes\/[^/]+$/);
  await expect(page.getByLabel('タイトル')).toHaveValue('新しいこと');
  await page.goto('/projects/my-notes/settings');
  await expect(page).toHaveURL(/\/projects\/notes\/settings$/);

  await page.getByRole('button', { name: 'プロジェクトから抜ける' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '抜ける' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText(
    '所有者が1人もいなくなります',
  );
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('button', { name: 'プロジェクトを削除' }).click();
  await expectAccessible(page);
  await page.getByRole('dialog').getByRole('button', { name: '削除' }).click();
  await expect(page.getByRole('heading', { name: 'プロジェクト', exact: true })).toBeVisible();
  await expect(page.getByText('My Notes')).toHaveCount(0);

  await page.getByRole('link', { name: 'アカウント' }).click();
  await expect(page.getByRole('heading', { name: '削除したプロジェクト' })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: '元に戻す' }).click();
  await expect(page.getByRole('button', { name: '元に戻す' })).toHaveCount(0);
  await page.getByRole('link', { name: 'My Notes' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('My Notes');
  expect(problems).toEqual([]);
});

test('規約に同意するまでは登録されず、版が変わると、もう一度尋ねる。同意しなくても、書き出しと退会はできる', async ({
  browser,
}) => {
  const { page, problems } = await openAs(browser);
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'プライバシーポリシー' })).toBeVisible();
  await signIn(page, 'alice@example.com');
  const heading = page.getByRole('heading', { name: '利用規約への同意' });
  await expect(heading).toBeVisible();
  await expect(page.getByText('2026年1月15日の版です')).toBeVisible();
  await expect(page.getByText('18歳以上の人だけが使えます')).toBeVisible();
  // 初めての人には、前の版との違いを見せない。
  await expect(page.getByText('変わったこと')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '利用規約' })).toHaveAttribute(
    'href',
    'https://example.com/terms',
  );
  await expectAccessible(page);
  expect(await query('select 1 from users')).toEqual([]);
  await page.getByRole('button', { name: '同意して使う' }).click();
  await expect(page.getByLabel('新しいプロジェクトの名前')).toBeVisible();
  await page.getByLabel('新しいプロジェクトの名前').fill('Trip');
  await page.getByRole('button', { name: '作る' }).click();
  await expect(page.getByRole('heading', { name: 'Trip' })).toBeVisible();

  await query("update agreements set version = '2025-01-15'");
  await page.reload();
  const again = page.getByRole('heading', { name: '新しい利用規約への同意' });
  await expect(again).toBeVisible();
  await expect(page.getByText('変わったこと：料金の決まりを足しました')).toBeVisible();
  await expectAccessible(page);

  // 同意しない人も、書き出しと退会の画面には進める。ノートの画面には進めない。
  await page.getByRole('link', { name: '「Trip」の設定' }).click();
  await expect(page.getByText('まだ同意していません')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'すべてのノートをMarkdownで書き出す' }).click();
  expect((await download).suggestedFilename()).toContain('.zip');
  await expectAccessible(page);
  await page.getByRole('link', { name: 'アカウント' }).click();
  await page.getByRole('button', { name: '退会する' }).click();
  await expect(page.getByRole('dialog', { name: '退会しますか？' })).toBeVisible();
  await page.getByRole('button', { name: 'やめる' }).click();
  await page.goto('/projects/trip');
  await expect(again).toBeVisible();

  await page.getByRole('button', { name: '同意して使う' }).click();
  await expect(page.getByRole('heading', { name: 'Trip' })).toBeVisible();
  await expect(page.getByText('まだ同意していません')).toHaveCount(0);
  expect(await query('select 1 from agreements')).toHaveLength(2);
  expect(problems).toEqual([]);
});

test('規約が変わる前に、どの画面でも知らせる。閉じても、アカウントの画面には残る', async ({
  browser,
}) => {
  const { page, problems } = await start(browser);
  const nextTerms = {
    ...TERMS,
    version: '2999-06-01',
    url: 'https://example.com/next',
    changes: '退会の決まりを足します',
  };
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), nextTerms } });
  });
  await page.reload();
  const notice = page.getByRole('complementary', { name: '規約の変更' });
  await expect(notice).toContainText('2999年6月1日から');
  await expect(notice).toContainText('変わること：退会の決まりを足します');
  await expect(notice.getByRole('link', { name: '利用規約' })).toHaveAttribute(
    'href',
    'https://example.com/next',
  );
  await expectAccessible(page);
  await notice.getByRole('button', { name: '閉じる' }).click();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await page.getByRole('link', { name: 'アカウント' }).click();
  await expect(page.getByText('変わること：退会の決まりを足します')).toBeVisible();
  await expect(notice).toHaveCount(0);
  await expectAccessible(page);
  expect(problems).toEqual([]);
});

test('ログインしていない人には、トップで製品を紹介する。ほかの画面を開いた人には、ログインだけを見せる', async ({
  browser,
}) => {
  const { page, problems } = await openAs(browser);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    '書いて、つなげて、話せるノート。',
  );
  // 招待がなくても始められるようには、読めないこと。
  await expect(page.getByText('いまは招待制です')).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'いまは、招待された人だけが使えます' }),
  ).toBeVisible();
  await expect(page.getByRole('link', { name: '利用規約' })).toBeVisible();
  await expect(page.getByText('と書いていました。')).toHaveCSS('opacity', '1');
  await expectAccessible(page);

  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = () =>
      page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
    expect(await overflow()).toBe(0);
  }
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await expect(page.getByText('と書いていました。')).toHaveCSS('opacity', '1');
  await expectAccessible(page);

  await page.goto('/projects/notes');
  await expect(page.getByLabel('開発用のメールアドレス')).toBeVisible();
  await expect(page.getByText('いまは招待制です')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('招待されていない人は入れず、使えないリンクはそう伝える', async ({ browser }) => {
  const { page, problems } = await openAs(browser);
  await page.goto('/');
  await signIn(page, 'stranger@example.com');
  await expect(page.getByRole('heading', { name: '招待が必要です' })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: '別のアカウントでログイン' }).click();
  await expect(page.getByLabel('開発用のメールアドレス')).toBeVisible();

  await page.goto('/invite#nonsense');
  await expect(page.getByRole('alert')).toContainText('この招待リンクは使えません');
  await page.goto('about:blank');
  await page.goto('/invite');
  await expect(page.getByText('リンクの一部が欠けています')).toBeVisible();
  expect(problems).toEqual([]);
});

test('退会すると、自分だけのプロジェクトごと消え、ログインの画面に戻る', async ({ browser }) => {
  const { page: alice, problems } = await start(browser);
  await invite(browser, alice);
  const askToWithdraw = async () => {
    await alice.getByRole('link', { name: 'アカウント' }).click();
    await alice.getByRole('button', { name: '退会する' }).click();
  };

  // 所有者がいなくなるプロジェクトがあれば、先に片付けてもらう。
  await askToWithdraw();
  await expect(alice.getByRole('alert')).toContainText('「Notes」の所有者が、あなただけです');
  await expectAccessible(alice);
  await alice.getByRole('alert').getByRole('link', { name: 'Notes' }).click();
  // 参加する前に読んだ一覧が、しばらく残っている。
  await alice.reload();
  await alice.getByRole('button', { name: 'bobを外す' }).click();
  await alice.getByRole('dialog').getByRole('button', { name: '外す' }).click();
  await expect(alice.getByRole('listitem').filter({ hasText: 'bob' })).toHaveCount(0);

  await askToWithdraw();
  await expect(alice.getByRole('dialog')).toContainText('あなただけのプロジェクト（「Notes」）');
  await expectAccessible(alice);
  await alice.getByRole('dialog').getByRole('button', { name: 'やめる' }).click();
  await alice.getByRole('button', { name: '退会する' }).click();
  await alice.getByRole('dialog').getByRole('button', { name: 'ログインし直して退会' }).click();
  await expect(alice.getByRole('status').filter({ hasText: '退会しました' })).toBeVisible();
  await expect(alice.getByText('いまは招待制です')).toHaveCount(0);
  await expect(alice).toHaveURL('/');
  await expectAccessible(alice);
  expect(await query('select 1 from users where email = $1', ['alice@example.com'])).toEqual([]);
  expect(await query('select 1 from projects')).toEqual([]);

  // 登録し直しても、前のものは戻らない。
  await register(alice, 'alice@example.com');
  await expect(alice.getByLabel('新しいプロジェクトの名前')).toBeVisible();
  await expect(alice.getByText('Notes')).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('退会したあと、ログインしたままのほかの端末は、ログインの画面に戻る', async ({ browser }) => {
  const { page, problems } = await openAs(browser);
  await page.route('**/api/session', (route) =>
    route.fulfill({
      status: 403,
      json: { error: { code: 'stale_sign_in', message: 'もう一度ログインしてください' } },
    }),
  );
  await page.goto('/');
  await signIn(page, 'alice@example.com');
  await page.waitForResponse('**/api/session');
  await expect(page.getByLabel('開発用のメールアドレス')).toBeVisible();
  expect(problems).toEqual([]);
});
