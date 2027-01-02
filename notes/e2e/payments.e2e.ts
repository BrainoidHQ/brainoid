import { request } from 'node:http';
import { expect, test } from '@playwright/test';
import { StripeStandIn } from '../apps/api/test/stripe-stand-in.ts';
import { ACCOUNT_URL, ADMIN_URL, DRIVE_URL, STRIPE_PORT } from './playwright.config.ts';
import {
  entrance,
  expectAccessible,
  openAs,
  query,
  register,
  resetDatabase,
  startSync,
  type Visitor,
} from './tools.ts';

/** Stripeからの知らせは、Accountの住所に届く。Nodeからは、その名前ではつなげないので、名乗るだけにする。 */
const stripe = new StripeStandIn(
  (body, signature) =>
    new Promise<void>((resolve, reject) => {
      const { host, port } = new URL(ACCOUNT_URL);
      const sending = request(
        {
          host: '127.0.0.1',
          port,
          path: '/api/account/payments/events',
          method: 'POST',
          headers: { Host: host, 'Stripe-Signature': signature },
        },
        (response) => {
          response.resume();
          response.once('end', () =>
            response.statusCode === 204
              ? resolve()
              : reject(new Error(`知らせを断られました：${response.statusCode}`)),
          );
        },
      );
      sending.once('error', reject);
      sending.end(body);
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

const PAGE = `${ACCOUNT_URL}/account`;
const next = ({ page }: Visitor) =>
  page.getByText(/^次は\d{4}年\d+月\d+日に、カードから680円を引き落とします/);

async function openAccount({ page }: Visitor) {
  await page.goto('/');
  await register(page, 'alice@example.com');
  await page.goto(`${PAGE}#plus`);
}

test('会費を申し込み、解約して、取り消す', async ({ browser }) => {
  const alice = await openAs(browser);
  const { page, problems } = alice;
  await page.goto('/');
  await register(page, 'alice@example.com');
  // Driveの、容量の表示から来られる。
  await page.goto(DRIVE_URL);
  await entrance(page).click();
  await page.getByRole('link', { name: 'Brainoid Plusなら30GBまで' }).click();
  await expect(page).toHaveURL(`${PAGE}#plus`);
  await expect(page.getByText('1GBから30GBになる、月680円（税込）の会費です')).toBeVisible();
  await expect(page.getByText('途中で解約した分の返金はありません')).toBeVisible();
  await expect(page.getByRole('link', { name: '特定商取引法に基づく表記' }).first()).toBeVisible();
  await expectAccessible(page);

  // 申し込みの画面まで行って、やめて戻る。
  await page.getByRole('button', { name: 'カードで申し込む' }).click();
  await expect(page.getByRole('heading', { name: '月680円' })).toBeVisible();
  await page.getByRole('link', { name: '戻る' }).click();
  await page.getByRole('button', { name: 'カードで申し込む' }).click();
  await page.getByRole('button', { name: '払う' }).click();
  await expect(page.getByRole('status').filter({ hasText: '申し込みが済みました' })).toBeVisible();
  await expect(page).toHaveURL(`${PAGE}#plus`);
  await expect(next(alice)).toBeVisible();
  await expect(page.getByText('使っています。画像や録音を、合わせて30GBまで')).toBeVisible();
  await expect(page.getByRole('button', { name: 'カードで申し込む' })).toHaveCount(0);
  await expectAccessible(page);
  await page.goto(DRIVE_URL);
  await expect(page.getByText('30GBのうち')).toBeVisible();
  await expect(page.getByRole('link', { name: /Brainoid Plusなら/ })).toHaveCount(0);

  await page.goto(`${PAGE}#plus`);
  await page.getByRole('button', { name: '解約する' }).click();
  await page.getByRole('button', { name: '契約を解約する' }).click();
  await expect(page.getByText('これからは引き落とされません')).toBeVisible();
  await expect(page.getByText(/^\d{4}年\d+月\d+日まで使えます。/)).toBeVisible();
  await expectAccessible(page);

  await page.getByRole('button', { name: '解約の取り消し・領収書' }).click();
  await page.getByRole('button', { name: '契約を続ける' }).click();
  await expect(next(alice)).toBeVisible();
  expect(problems).toEqual([]);
});

test('AIの残高を買う', async ({ browser }) => {
  const alice = await openAs(browser);
  const { page, problems } = alice;
  await openAccount(alice);
  const buying = page.getByRole('button', { name: '1,000円分を買う' });
  await expect(buying).toBeVisible();
  await page.setViewportSize({ width: 375, height: 700 });
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(await wide()).toBeLessThanOrEqual(0);
  await buying.click();
  await expect(page.getByRole('heading', { name: '1000円' })).toBeVisible();
  await page.getByRole('button', { name: '払う' }).click();
  await expect(page.getByRole('status').filter({ hasText: '残高を足しました' })).toBeVisible();
  await expect(page).toHaveURL(`${PAGE}#balance`);
  await expect(page.locator('.amount')).toHaveText('2,250円');
  await expect(page.getByText('買った分 1,000円（期限なし）')).toBeVisible();
  await expectAccessible(page);
  await page.goto(ADMIN_URL);
  await expect(page.getByText('まだ使われていないAIの残高は、全員で1,000円です')).toBeVisible();
  await expectAccessible(page);

  // まだ使っていない分と合わせて、1万円までしか買えない。
  await query(
    "update account.credits set amount = 7500000000, remaining = 7500000000 where kind = 'deposit'",
  );
  await page.goto(`${PAGE}#balance`);
  await expect(page.getByRole('button', { name: '1,000円分を買う' })).toBeVisible();
  await expect(page.getByRole('button', { name: '3,000円分を買う' })).toHaveCount(0);
  await query(
    "update account.credits set amount = 1000000000, remaining = 1000000000 where kind = 'deposit'",
  );
  await page.reload();

  // 退会すると、使わなかった分がカードに戻る。
  await page.getByRole('button', { name: '退会する' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('買って使わなかった1,000円は、払ったカードに返します');
  await expectAccessible(page);
  await dialog.getByRole('button', { name: 'ログインし直して退会' }).click();
  await expect(page.getByText('退会しました')).toBeVisible();
  const [charge] = stripe.charges.values();
  expect(charge?.refunds.map(({ yen }) => yen)).toEqual([1_000]);
  expect(problems).toEqual([]);
});

test('会費を払っている人がクーポンを使うと、次の引き落としが先になる', async ({ browser }) => {
  const alice = await openAs(browser);
  const { page, problems } = alice;
  await openAccount(alice);
  await page.getByRole('button', { name: 'カードで申し込む' }).click();
  await page.getByRole('button', { name: '払う' }).click();
  await expect(next(alice)).toBeVisible();
  const before = await next(alice).innerText();

  await page.goto(`${ADMIN_URL}/coupons`);
  await page.getByLabel('渡す人のメモ').fill('自分');
  await page.getByLabel('渡すPlusの期間（1人分）').selectOption('3か月');
  await page.getByLabel('渡す残高（1人分）').selectOption('渡さない');
  await page.getByRole('button', { name: 'クーポンを作る' }).click();
  await page.goto(await page.getByLabel('このリンクを送ってください').inputValue());
  await page.getByRole('button', { name: 'クーポンを使う' }).click();
  const told = page.getByText(/会費の次の引き落としは、\d{4}年\d+月\d+日になりました/);
  await expect(told).toBeVisible();
  await expectAccessible(page);

  await page.goto(`${PAGE}#plus`);
  const day = /\d{4}年\d+月\d+日/;
  const [after = ''] = day.exec(await next(alice).innerText()) ?? [];
  await page.goto(PAGE);
  expect(before).not.toContain(after);
  expect(problems).toEqual([]);
});

test('引き落とせないと伝え、払えると元に戻る。退会すると、支払いも終わる', async ({ browser }) => {
  const alice = await openAs(browser);
  const { page, problems } = alice;
  await openAccount(alice);
  await page.getByRole('button', { name: 'カードで申し込む' }).click();
  await page.getByRole('button', { name: '払う' }).click();
  await expect(next(alice)).toBeVisible();
  const [subscription] = stripe.subscriptions.values();
  if (!subscription) throw new Error('契約がありません');

  await stripe.renew(subscription, false);
  await page.goto('/');
  const notice = page.getByLabel('アカウントからのお知らせ');
  await expect(notice).toContainText('カードから引き落とせませんでした');
  await notice.getByRole('link', { name: '支払いを直す' }).click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('会費の680円を、カードから引き落とせませんでした');
  await expectAccessible(page);
  await stripe.change(subscription, { status: 'active' });
  await page.reload();
  await expect(next(alice)).toBeVisible();

  await page.getByRole('button', { name: '退会する' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('カードでの会費の支払いも、すぐに終わります');
  await dialog.getByRole('button', { name: 'ログインし直して退会' }).click();
  await expect(page.getByText('退会しました')).toBeVisible();
  expect(subscription.status).toBe('canceled');
  expect(await query('select 1 from account.cards')).toEqual([]);
  expect(problems).toEqual([]);
});
