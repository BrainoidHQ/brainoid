import { expect, test } from '@playwright/test';
import { StripeStandIn } from '../apps/api/test/stripe-stand-in.ts';
import { APP_URL, STRIPE_PORT } from './playwright.config.ts';
import {
  expectAccessible,
  openAs,
  query,
  register,
  resetDatabase,
  startSync,
  type Visitor,
} from './tools.ts';

const stripe = new StripeStandIn((body, signature) =>
  fetch(`${APP_URL}/api/stripe/events`, {
    method: 'POST',
    body,
    headers: { 'Stripe-Signature': signature },
  }),
);

let stopSync: () => Promise<void>;
test.beforeAll(async () => {
  ({ stop: stopSync } = await startSync());
  await stripe.listen(STRIPE_PORT);
});
test.afterAll(async () => {
  await stripe.close();
  await stopSync();
});
test.beforeEach(async () => {
  stripe.clear();
  await resetDatabase();
});

const day = /\d+月\d+日/;

test('カードで申し込み、AIプランを使い、解約して、取り消す', async ({ browser }) => {
  const { page, problems } = await openAs(browser);
  await page.goto('/account#plan');
  await register(page, 'alice@example.com');
  await expect(page.getByText('月980円（税込）で、毎月使えるAIの量が')).toContainText('10倍');
  await expect(page.getByText('途中で解約した分の返金はありません')).toBeVisible();
  await expect(page.getByRole('link', { name: '特定商取引法に基づく表記' })).toBeVisible();
  await expectAccessible(page);

  // 申し込みの画面まで行って、やめて戻る。
  await page.getByRole('button', { name: 'カードで申し込む' }).click();
  await expect(page.getByRole('heading', { name: '月980円' })).toBeVisible();
  await page.getByRole('link', { name: '戻る' }).click();
  await expect(page.getByText('無料プラン', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'カードで申し込む' }).click();
  await page.getByRole('button', { name: '払う' }).click();
  await expect(page.getByRole('status').filter({ hasText: '申し込みが済みました' })).toBeVisible();
  await expect(page).toHaveURL('/account#plan');
  await expect(page.getByText('AIプラン', { exact: true })).toBeVisible();
  const next = page.getByText(/^次は\d+月\d+日に、カードから980円を引き落とします/);
  await expect(next).toBeVisible();
  const [date = ''] = day.exec(await next.innerText()) ?? [];
  const left = page.getByText('使えるAIの残りは100%です。');
  await expect(left).toContainText(`${date}に100%へ戻ります`);
  await expect(page.getByRole('button', { name: 'カードで申し込む' })).toHaveCount(0);
  await expectAccessible(page);

  await page.getByRole('button', { name: '解約する' }).click();
  await page.getByRole('button', { name: '契約を解約する' }).click();
  await expect(page.getByText('これからは引き落とされません')).toBeVisible();
  await expect(page.getByText(/^AIプラン（\d{4}年\d+月\d+日まで。/)).toBeVisible();
  await expect(left).not.toContainText('戻ります');
  await expectAccessible(page);

  await page.getByRole('button', { name: '解約の取り消し・領収書' }).click();
  await page.getByRole('button', { name: '契約を続ける' }).click();
  await expect(page.getByText(/^次は\d+月\d+日に/)).toBeVisible();
  expect(problems).toEqual([]);
});

test('引き落とせないと伝え、払えると元に戻る。退会すると、支払いも終わる', async ({ browser }) => {
  const { page, problems }: Visitor = await openAs(browser);
  await page.goto('/account');
  await register(page, 'alice@example.com');
  await page.getByRole('button', { name: 'カードで申し込む' }).click();
  await page.getByRole('button', { name: '払う' }).click();
  await expect(page.getByText(/^次は/)).toBeVisible();
  const [subscription] = stripe.subscriptions.values();
  if (!subscription) throw new Error('契約がありません');

  await stripe.renew(subscription, false);
  await page.reload();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('カードから980円を引き落とせませんでした');
  await expect(alert).toContainText(day);
  await expect(alert).toContainText('前の1か月のAIの残りを使えます');
  await expectAccessible(page);
  await stripe.change(subscription, { status: 'active' });
  await page.reload();
  await expect(page.getByText(/^次は/)).toBeVisible();

  await page.getByRole('button', { name: '退会する' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('カードの支払いも、すぐに終わります');
  await dialog.getByRole('button', { name: 'ログインし直して退会' }).click();
  await expect(page.getByText('退会しました')).toBeVisible();
  expect(subscription.status).toBe('canceled');
  expect(await query('select 1 from card_payments')).toEqual([]);
  expect(problems).toEqual([]);
});
