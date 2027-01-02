import { expect, type Page, test } from '@playwright/test';
import {
  expectAccessible,
  openNote,
  resetDatabase,
  start,
} from '../../../app/test/browser/tools.ts';

/** 開いたままの画面が、まだ読み込んでいない部分を開くときのこと。 */

test.beforeEach(resetDatabase);

/** 設定の画面のファイルが、もうサーバーにない。 */
async function loseSettings(page: Page) {
  const state = { isLost: true, isReplaced: false, visits: 0 };
  const home = new URL(page.url()).origin;
  await page.route('**/assets/settings-*.js', (route) =>
    state.isLost ? route.fulfill({ status: 404 }) : route.continue(),
  );
  await page.route(
    ({ origin, pathname }) => origin === home && !/^\/(api|assets)\//.test(pathname),
    (route) => {
      if (route.request().isNavigationRequest()) {
        // 開き直すと、いまサーバーにある画面になる。
        state.visits++;
        if (state.isReplaced) state.isLost = false;
        return route.continue();
      }
      if (!state.isReplaced) return route.continue();
      return route.fulfill({ body: '<script type="module" src="/assets/index-new.js"></script>' });
    },
  );
  await page.reload();
  await expect(page.getByRole('link', { name: '設定' })).toBeVisible();
  state.visits = 0;
  return state;
}
const heading = (page: Page) => page.getByRole('heading', { name: '設定' });

test('サーバーが新しい版に入れ替わっていたら、開き直して、行き先の画面を出す', async ({
  browser,
}) => {
  const { page } = await start(browser);
  const state = await loseSettings(page);
  state.isReplaced = true;
  await page.getByRole('link', { name: '設定' }).click();
  await expect(heading(page)).toBeVisible();
  await expect(page).toHaveURL(/\/projects\/notes\/settings$/);
  expect(state.visits).toBe(1);
});

test('開き直しても直らない失敗では、真っ白にせず、案内を出す。ほかの画面には進める', async ({
  browser,
}) => {
  const { page } = await start(browser);
  const state = await loseSettings(page);
  await page.getByRole('link', { name: '設定' }).click();
  await expect(page.getByRole('alert')).toContainText('問題が発生しました');
  await expectAccessible(page);
  expect(state.visits).toBe(0);
  await page.goBack();
  await expect(page.getByRole('button', { name: '＋ 新しいノート' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);

  await page.goForward();
  state.isLost = false;
  await page.getByRole('button', { name: 'もう一度試す' }).click();
  await expect(heading(page)).toBeVisible();
});

test('電波が切れていても、前に開いたことのない画面に進める', async ({ browser }) => {
  const { context, page, problems } = await start(browser);
  await openNote(page, '電車');
  await page.waitForLoadState('networkidle');
  await context.setOffline(true);
  await page.getByRole('link', { name: 'AIに聞く' }).first().click();
  await expect(page.getByRole('heading', { name: 'AIに聞く' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('電波が切れて読み込めないときは、つながるまで、いまの画面を閉じない', async ({ browser }) => {
  const { context, page } = await start(browser);
  const state = await loseSettings(page);
  await context.setOffline(true);
  await page.getByRole('link', { name: '設定' }).click();
  await expect(page.getByRole('alert')).toContainText('接続できません');
  await page.getByRole('button', { name: 'もう一度試す' }).click();
  await expect(page.getByRole('alert')).toContainText('接続できません');
  expect(state.visits).toBe(0);
  state.isLost = false;
  await context.setOffline(false);
  await page.getByRole('button', { name: 'もう一度試す' }).click();
  await expect(heading(page)).toBeVisible();
});
