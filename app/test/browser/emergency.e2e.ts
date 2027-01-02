import { expect, test } from '@playwright/test';
import { ADMIN_URL } from '../playwright.config.ts';
import {
  body,
  entrance,
  expectAccessible,
  invite,
  openNote,
  query,
  resetDatabase,
  start,
  startSync,
  stored,
} from './tools.ts';

/** 管理画面の「緊急」。運営する人が、機能を止めて戻し、全員をログアウトさせる。 */

let stopSync: () => Promise<void>;
test.beforeAll(async () => {
  ({ stop: stopSync } = await startSync());
});
test.afterAll(() => stopSync());
test.beforeEach(resetDatabase);

test('サービスを止めても、書いている途中の文章は残り、元に戻すと保存される', async ({
  browser,
}) => {
  const { page: alice, problems: aliceProblems } = await start(browser);
  const { page: bob, problems: bobProblems } = await invite(browser, alice);
  await openNote(bob, '感想');
  await body(bob).click();
  await bob.keyboard.type('止める前');
  await expect.poll(() => stored('感想')).toBe('止める前');

  await alice.goto(ADMIN_URL);
  await alice.getByRole('link', { name: '緊急ページを開く' }).click();
  await expect(alice.getByRole('heading', { level: 1 })).toHaveText('緊急');
  await expect(alice.getByRole('listitem')).toHaveCount(7);
  await expectAccessible(alice);
  await alice.getByRole('button', { name: 'サービス全体を停止' }).click();
  const dialog = alice.getByRole('dialog', { name: 'サービス全体を停止しますか？' });
  await expect(dialog).toContainText('だれも利用できなくなります');
  await expectAccessible(alice);
  await dialog.getByRole('button', { name: '停止' }).click();
  await expect(alice.getByRole('status')).toHaveText('サービス全体を停止しました');
  await expect(alice.getByText(/から停止中です/)).toBeVisible();
  await expectAccessible(alice);

  const late = await bob.context().newPage();
  await late.goto('/projects/notes');
  await expect(late.getByText(/停止しています/)).toBeVisible();
  await expectAccessible(late);
  await bob.keyboard.type('、止めている間');
  await expect(body(bob)).toHaveText('止める前、止めている間');
  expect(await stored('感想')).toBe('止める前');

  await alice.getByRole('button', { name: 'サービス全体を再開' }).click();
  await expect(alice.getByRole('status')).toHaveText('サービス全体を再開しました');
  await expect.poll(() => stored('感想'), { timeout: 90_000 }).toBe('止める前、止めている間');
  expect([...aliceProblems, ...bobProblems]).toEqual([]);
});

test('全員をログアウトさせると、開いている画面も切れる。ログインし直すと続きから使える', async ({
  browser,
}) => {
  const { page: alice, problems: aliceProblems } = await start(browser);
  const { page: bob, problems: bobProblems } = await invite(browser, alice);
  await openNote(bob, '感想');

  // 管理画面は、入口（IAP）が別に守っているので、自分は閉め出されない。
  await alice.goto(`${ADMIN_URL}/emergency`);
  await alice.getByRole('button', { name: '全員をログアウトさせる' }).click();
  const dialog = alice.getByRole('dialog', { name: '全員をログアウトさせますか？' });
  await dialog.getByRole('button', { name: 'ログアウトさせる' }).click();
  await expect(alice.getByRole('status')).toHaveText('全員をログアウトさせました（端末2台）');

  await bob.goto('/');
  await expect(entrance(bob)).toBeVisible();
  expect(await query('select 1 from account.logins')).toEqual([]);
  expect([...aliceProblems, ...bobProblems]).toEqual([]);
});
