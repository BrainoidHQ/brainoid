import { type ChildProcess, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { type Browser, type BrowserContext, expect, type Page } from '@playwright/test';
import pg from 'pg';
import { APP_URL, DATABASE_URL, SYNC_ENV, SYNC_PORT } from './playwright.config.ts';

export async function query<T>(sql: string, values: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return (await client.query(sql, values)).rows as T[];
  } finally {
    await client.end();
  }
}

export async function resetDatabase(): Promise<void> {
  await query(
    `truncate users, projects, retired_usernames, drive.files, account.accounts, account.coupons,
     account.logins cascade`,
  );
}

export interface Sync {
  /** 本番の入れ替えと同じく、終わりの合図を送って、止まるのを待つ。 */
  stop(): Promise<void>;
}

/** 本番と同じ、組み立て済みの同期サーバーを動かす。 */
export async function startSync(): Promise<Sync> {
  const child: ChildProcess = spawn(process.execPath, ['apps/api/dist/sync-server.js'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, ...SYNC_ENV },
    stdio: 'inherit',
  });
  // 試験が途中で落ちても、サーバーを残さない。
  const kill = () => child.kill();
  process.once('exit', kill);
  await expect
    .poll(
      () =>
        fetch(`http://127.0.0.1:${SYNC_PORT}/sync/health`).then(
          (r) => r.ok,
          () => false,
        ),
      {
        timeout: 15_000,
      },
    )
    .toBe(true);
  return {
    stop: () =>
      new Promise((resolve) => {
        process.off('exit', kill);
        child.once('exit', () => resolve());
        child.kill('SIGTERM');
      }),
  };
}

export interface Visitor {
  context: BrowserContext;
  page: Page;
  problems: string[];
}

/** 1人分のブラウザ。画面で起きたエラーを、見落とさずに失敗にする。 */
export async function openAs(browser: Browser): Promise<Visitor> {
  const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(String(error)));
  page.on('console', (message) => {
    // 403や404、接続が切れたことは、ブラウザが必ず記録する。画面の表示は各テストで確かめる。
    // 開けない画像の中身は、試験の記録を取るPlaywrightが、画面の代わりに読みに行って止められる。
    const isNetwork =
      /^Failed to load resource|^WebSocket connection to|^Connecting to 'blob:/.test(
        message.text(),
      );
    if (message.type() === 'error' && !isNetwork) problems.push(message.text());
  });
  return { context, page, problems };
}

/** サーバーが渡す設定の一部を、変えて見せる。 */
export async function changeConfig(
  page: Page,
  change: Record<string, unknown>,
  server = APP_URL,
): Promise<void> {
  await page.route('**/api/config', async (route) => {
    // Nodeは、localhostの下の名前につなげない。設定は、NotesとAccountのどちらで聞いても同じ。
    const response = await fetch(`${server}/api/config`);
    await route.fulfill({ json: { ...(await response.json()), ...change } });
  });
}

/** Notesにある、ログインの入口。 */
export const entrance = (page: Page) =>
  page.getByRole('main').getByRole('link', { name: 'ログイン', exact: true });

/** ログインの画面まで進む。もう出ていれば、何もしない。 */
export async function openSignIn(page: Page): Promise<void> {
  const field = page.getByLabel('開発用のメールアドレス');
  await expect(entrance(page).or(field)).toBeVisible();
  if (!(await field.isVisible())) await entrance(page).click();
}

/** Notesの入口か、Accountの画面から、ログインする。 */
export async function signIn(page: Page, email: string): Promise<void> {
  await openSignIn(page);
  await page.getByLabel('開発用のメールアドレス').fill(email);
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
}

/** 初めての人としてログインし、規約に同意して、使い始める。 */
export async function register(page: Page, email: string): Promise<void> {
  await signIn(page, email);
  const agree = page.getByRole('button', { name: '同意して使う' });
  await agree.click();
  // 登録が済む前に、ほかの画面へ移らないようにする。
  await expect(agree).toHaveCount(0);
}

/** withinを渡すと、その中だけを見る。 */
export async function expectAccessible(page: Page, within = 'html'): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).include(within).analyze();
  expect(violations.map(({ id, nodes }) => ({ id, where: nodes.map((n) => n.html) }))).toEqual([]);
}

export const body = (page: Page) => page.getByRole('textbox', { name: '本文' });
export const ready = (page: Page) =>
  expect(page.locator('.text[contenteditable="true"]')).toBeVisible();
/** 上の帯の、ノートを探す欄。 */
export const search = (page: Page) =>
  page.getByRole('searchbox', { name: 'このプロジェクトのノートを探す' });
export const lines = (page: Page) => page.locator('.text > *');

/** 最初のユーザー名は毎回変わるので、本文に書ける名前を決めておく。 */
export async function setUsername(email: string, name: string): Promise<void> {
  await query(
    `update usernames set name = $2, name_key = $2
     where user_id = (select id from users where email = $1)`,
    [email, name],
  );
}

/** ログインして、プロジェクトを1つ作る。 */
export async function start(browser: Browser): Promise<Visitor> {
  const visitor = await openAs(browser);
  const { page } = visitor;
  await page.goto('/');
  await register(page, 'alice@example.com');
  await page.getByLabel('新しいプロジェクトの名前').fill('Notes');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/projects\/notes$/);
  // 使い方のノートは、editing.e2e.tsで見る。ほかの試験は、空のところから始める。
  await query('delete from notes');
  await setUsername('alice@example.com', 'alice');
  await page.reload();
  return visitor;
}

/** プロジェクトの最初の画面にある、いつも使うノートへの入口。 */
export const shortcuts = (page: Page) => page.getByRole('navigation', { name: 'いつも使うノート' });

/** 画面の時計で見た、今日から数えた日のノートのタイトル。 */
export const dayTitle = (page: Page, after = 0) =>
  page.evaluate((count) => {
    const day = new Date();
    day.setDate(day.getDate() + count);
    return day.toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric' });
  }, after);

export async function openNote(page: Page, title: string): Promise<void> {
  await page.goto(`/projects/notes/notes/${encodeURIComponent(title)}`);
  await ready(page);
}

/** 友達を招待して、同じプロジェクトに入ってもらう。 */
export async function invite(browser: Browser, host: Page): Promise<Visitor> {
  await host.goto('/projects/notes/settings');
  await host.getByRole('button', { name: '招待リンクを作成' }).click();
  const link = await host.getByLabel('このリンクを送ってください').inputValue();
  const guest = await openAs(browser);
  await guest.page.goto(link);
  await signIn(guest.page, 'bob@example.com');
  await guest.page.getByRole('button', { name: '参加する' }).click();
  await expect(guest.page).toHaveURL(/\/projects\/notes$/);
  await setUsername('bob@example.com', 'bob');
  await guest.page.reload();
  return guest;
}

export const stored = async (title: string): Promise<string> => {
  const [row] = await query<{ markdown: string }>(
    `select s.markdown from note_snapshots s join notes p on p.id = s.note_id
     where p.title = $1 order by s.seq desc limit 1`,
    [title],
  );
  return row?.markdown ?? '';
};

/** 本文の文字の数を、画面が描き直されるたびに見て、変わるたびに控える。返す関数を呼ぶと、そこまでの分がわかる。 */
export async function watchGrowth(page: Page): Promise<() => Promise<number[]>> {
  const sizes = await page.evaluateHandle(() => {
    const seen: number[] = [];
    const look = () => {
      const size = document.querySelector('.text')?.textContent?.length ?? 0;
      if (size !== seen.at(-1)) seen.push(size);
      requestAnimationFrame(look);
    };
    look();
    return seen;
  });
  return () => sizes.jsonValue();
}
