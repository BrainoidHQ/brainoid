import type {
  AccountNotice,
  CreateCoupon,
  CreatedCoupon,
  PaymentPage,
  PersonUsage,
  Plus,
  UnusedBalance,
  UsedCoupon,
  Withdrawal,
} from '@brainoid/account-contract';
import { countMismatches } from '@brainoid/account-core';
import type { StorageUse } from '@brainoid/drive-contract';
import type { Me, PublicConfig } from '@brainoid/shared-contract';
import { log } from '@brainoid/shared-server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseAdminEnv } from '../../../admin/api/src/env.ts';
import { parseServerEnv } from '../../../app/src/parts/env.ts';
import {
  alice,
  balanceOf,
  bob,
  call,
  carol,
  database,
  expectError,
  manage,
  ok,
  type Person,
  spend,
  startAdmin,
  startApi,
  URLS,
  useApi,
} from '../../../app/test/setup.ts';
import {
  eventBody,
  PORTAL,
  StripeStandIn,
  sign,
  WEBHOOK_SECRET,
} from '../../../app/test/stripe-stand-in.ts';
import { until } from '../../../app/test/sync-tools.ts';

useApi();

const HOUR = 60 * 60;
const DAY = 24 * HOUR;
const GB = 1024 ** 3;
const PAGE = `${URLS.account}/account`;
const EVENTS = '/api/account/payments/events';
let api: ReturnType<typeof startApi>;
let admin: ReturnType<typeof startAdmin>;
const tell = async (body: string, signature: string) =>
  api.request(EVENTS, { method: 'POST', body, headers: { 'Stripe-Signature': signature } });
const stripe = new StripeStandIn(tell);
const settings = () => ({
  FILES_DIR: '/tmp/unused',
  STRIPE_SECRET_KEY: 'rk_test_stand_in',
  STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
  STRIPE_PORTAL: PORTAL,
  STRIPE_API_URL: stripe.url,
  DISCLOSURE_URL: 'https://example.com/tokushoho',
});

beforeAll(async () => {
  await stripe.listen();
  api = startApi({}, settings());
  const { STRIPE_SECRET_KEY, STRIPE_API_URL } = settings();
  admin = startAdmin({ STRIPE_SECRET_KEY, STRIPE_API_URL });
});
beforeEach(async () => {
  stripe.clear();
  await ok(call(alice, 'POST', '/session'));
});
afterEach(async () => {
  expect(stripe.mistakes).toEqual([]);
  expect(await countMismatches(database.db)).toBe(0);
});
afterAll(() => stripe.close());

const ask = <T>(who: Person | null, method: string, path: string, body?: unknown) =>
  call<T>(who, method, path, body, api);
const plusOf = (who = alice) => ok(ask<Plus>(who, 'GET', '/account/plus'));
const limitOf = async (who = alice) =>
  (await ok(ask<StorageUse>(who, 'GET', '/files/use'))).limit / GB;
const start = (who = alice) => ask<PaymentPage>(who, 'POST', '/account/payments/plus');
const deposit = (yen: number, who = alice) =>
  ask<PaymentPage>(who, 'POST', '/account/payments/deposit', { yen });
const open = (to: 'all' | 'cancel', who = alice) =>
  ask<PaymentPage>(who, 'POST', '/account/payments/open', { to });
const refresh = (who = alice) => ok(ask(who, 'POST', '/account/payments/refresh'));
const noticeOf = async (who = alice) =>
  (await ok(ask<{ notice: AccountNotice | null }>(who, 'GET', '/account/notice'))).notice;
const last = (url: string) => url.split('/').at(-1) ?? '';
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const now = () => Math.floor(Date.now() / 1000);
const sql = (text: string, values: unknown[] = []) => database.pool.query(text, values);

async function subscribe(who = alice) {
  const subscription = await stripe.pay(last((await ok(start(who))).url));
  if (!subscription) throw new Error('契約がありません');
  return subscription;
}
async function coupon(months: number, change: Partial<CreateCoupon> = {}) {
  const input = { memo: '', yen: 0, months, people: 5, ...change };
  return (await ok(manage<CreatedCoupon>('POST', '/coupons', input))).token;
}
const apply = (who: Person, token: string) =>
  ask<UsedCoupon>(who, 'POST', '/account/coupons/apply', { token });
const give = async (who: Person, months: number) => ok(apply(who, await coupon(months)));
/** 日本時間の日付で数えた、nか月後。 */
async function monthsAfter(seconds: number, months: number): Promise<number> {
  const { rows } = await sql(
    `select extract(epoch from ((to_timestamp($1) at time zone 'Asia/Tokyo')
       + make_interval(months => $2)) at time zone 'Asia/Tokyo')::int as at`,
    [seconds, months],
  );
  return rows[0].at;
}
/** 使える期限は、画面に出す日付より長いことがあるので、行を直に見る。 */
const usableUntil = async () =>
  (await sql('select usable_until from account.cards')).rows[0]?.usable_until?.toISOString() ??
  null;
const stop = async (who: Person) => {
  const { id } = await ok(ask<Me>(who, 'POST', '/session'));
  return manage('PUT', `/people/${id}/stop`, { reason: '使いすぎ' }, admin);
};

describe('会費を申し込む', () => {
  it('払うと、すぐに30GBになり、次に払う日がわかる', async () => {
    const config = await ok(ask<PublicConfig>(null, 'GET', '/config'));
    expect(config.plus).toMatchObject({ yen: 680, gb: 30, freeGb: 1 });
    expect(config.payments).toEqual({
      disclosureUrl: 'https://example.com/tokushoho',
      isTest: true,
    });
    const { url } = await ok(start());
    expect(await plusOf()).toEqual({
      isActive: false,
      endsAt: null,
      payment: null,
      hasReceipts: false,
    });
    expect(await limitOf()).toBe(1);

    const { params } = stripe.checkouts.get(last(url)) ?? {};
    expect(Object.fromEntries(params ?? [])).toMatchObject({
      mode: 'subscription',
      locale: 'ja',
      'line_items[0][price_data][unit_amount]': '680',
      'line_items[0][price_data][currency]': 'jpy',
      'line_items[0][price_data][tax_behavior]': 'inclusive',
      'line_items[0][price_data][recurring][interval]': 'month',
      success_url: `${PAGE}?payment=started#plus`,
      cancel_url: `${PAGE}#plus`,
    });
    expect(params?.has('subscription_data[trial_end]')).toBe(false);
    // 特定商取引法が、最後の画面に求めるもの。
    const promised = params?.get('custom_text[submit][message]') ?? '';
    for (const part of [
      '本日680円（税込）',
      '1か月ごと',
      '目安は8,160円',
      '合計30GBまで保存できます（無料プランは1GB）',
      '履歴が1年間残ります（無料プランは30日間）',
      'いつでも解約',
      '返金はありません',
      'https://example.com/tokushoho',
    ]) {
      expect(promised).toContain(part);
    }

    const subscription = await stripe.pay(last(url));
    expect(subscription?.metadata.app).toBe(URLS.account);
    expect(await plusOf()).toEqual({
      isActive: true,
      endsAt: null,
      payment: { state: 'renewing', yen: 680, at: iso(subscription?.end ?? 0) },
      hasReceipts: true,
    });
    expect(await limitOf()).toBe(30);
    expect([...stripe.customers.values()]).toEqual([{ email: alice.email, isDeleted: false }]);
  });

  it('知らせが届かなくても、画面に戻ったときと、次に払う日を過ぎたときに、聞き直す', async () => {
    stripe.isTelling = false;
    const subscription = await subscribe();
    expect(await plusOf()).toMatchObject({ isActive: false });
    await refresh();
    expect(await plusOf()).toMatchObject({ isActive: true, payment: { state: 'renewing' } });

    await stripe.renew(subscription);
    await sql("update account.cards set at = now() - interval '1 second'");
    stripe.isDown = true;
    expect(await plusOf()).toMatchObject({ isActive: true });
    stripe.isDown = false;
    expect(await plusOf()).toMatchObject({ payment: { at: iso(subscription.end) } });
  });

  it('申し込みの画面をいくつ開いても、払えるのは最後の1つだけ。残高を買う画面は閉じない', async () => {
    const first = last((await ok(start())).url);
    const buying = last((await ok(deposit(500))).url);
    const second = last((await ok(start())).url);
    await expect(stripe.pay(first)).rejects.toThrow('もう払えません');
    await stripe.pay(second);
    await stripe.pay(buying);
    await expectError(start(), 400, 'bad_request');
    expect(stripe.customers.size).toBe(1);
  });

  it('ほかの画面で払い終えたことが、まだ伝わっていなくても、二重に申し込ませない', async () => {
    stripe.isTelling = false;
    await subscribe();
    await expectError(start(), 400, 'bad_request');
  });

  it('同時に押しても、Stripeには1人として登録される', async () => {
    await Promise.all([start(), start(), start()]);
    expect(stripe.customers.size).toBe(1);
    expect([...stripe.checkouts.values()].filter(({ status }) => status === 'open')).toHaveLength(
      1,
    );
  });

  it('Stripeとつながらなければ、断って、何も変えない', async () => {
    stripe.isDown = true;
    await expectError(start(), 503, 'payment_unavailable');
    expect(await plusOf()).toMatchObject({ isActive: false });
    stripe.isDown = false;
    await subscribe();
    expect(await plusOf()).toMatchObject({ isActive: true });
  });

  it('会費を変えても、前に申し込んだ人の会費は変わらない', async () => {
    const subscription = await subscribe();
    await ok(give(bob, 1).then((body) => ({ status: 200, body })));
    await sql('update account.accounts set plus_until = now()');
    api = startApi({}, { ...settings(), PLUS_YEN: 980 });
    try {
      await stripe.renew(subscription);
      expect((await plusOf()).payment?.yen).toBe(680);
      expect((await subscribe(bob)).yen).toBe(980);
    } finally {
      api = startApi({}, settings());
    }
  });

  it('支払いの設定のないサーバーと、Plusのないサーバーでは、申し込めない', async () => {
    expect((await ok(call<PublicConfig>(null, 'GET', '/config'))).payments).toBeNull();
    await expectError(call(alice, 'POST', '/account/payments/plus'), 503, 'payment_unavailable');
    const other = startApi({}, { ...settings(), STORAGE_GB_WITH_PLUS: undefined });
    await expectError(
      call(alice, 'POST', '/account/payments/plus', undefined, other),
      400,
      'bad_request',
    );
  });
});

describe('続ける、やめる', () => {
  it('毎月延びる。知らせが少し遅れても、使える', async () => {
    const subscription = await subscribe();
    expect(await usableUntil()).toBe(iso(subscription.end + 7 * DAY));
    await stripe.renew(subscription);
    expect(await usableUntil()).toBe(iso(subscription.end + 7 * DAY));
    expect((await plusOf()).payment).toMatchObject({ at: iso(subscription.end) });
  });

  it('解約すると、払った期間の終わりまで使える。取り消すと、続く', async () => {
    const subscription = await subscribe();
    const { url } = await ok(open('cancel'));
    expect(Object.fromEntries(stripe.portals.get(last(url))?.params ?? [])).toMatchObject({
      configuration: PORTAL,
      return_url: `${PAGE}?payment=changed#plus`,
      'flow_data[type]': 'subscription_cancel',
      'flow_data[subscription_cancel][subscription]': subscription.id,
    });
    await stripe.change(subscription, { cancelAt: subscription.end });
    const endsAt = iso(subscription.end);
    expect(await plusOf()).toMatchObject({
      isActive: true,
      endsAt,
      payment: { state: 'canceling', at: endsAt },
    });
    expect(await usableUntil()).toBe(endsAt);

    await stripe.change(subscription, { cancelAt: null });
    expect(await plusOf()).toMatchObject({ endsAt: null, payment: { state: 'renewing' } });

    await stripe.change(subscription, { status: 'canceled' });
    expect(await plusOf()).toEqual({
      isActive: false,
      endsAt: null,
      payment: null,
      hasReceipts: true,
    });
    // 領収書は、あとからも見られる。申し込み直すこともできる。
    const receipts = await ok(open('cancel'));
    expect(stripe.portals.get(last(receipts.url))?.params.has('flow_data[type]')).toBe(false);
    await subscribe();
    expect(await plusOf()).toMatchObject({ isActive: true, payment: { state: 'renewing' } });
  });

  it('引き落とせないと、知らせて、7日だけ使える。払えると、元に戻る', async () => {
    const subscription = await subscribe();
    expect(await noticeOf()).toBeNull();
    await stripe.change(subscription, { start: now() - 30 * DAY, end: now() - HOUR });
    await stripe.renew(subscription, false);
    const until = iso(subscription.start + 7 * DAY);
    expect(await plusOf()).toMatchObject({
      isActive: true,
      endsAt: until,
      payment: { state: 'failing', at: until },
    });
    expect(await noticeOf()).toBe('plusFailing');
    await ok(ask(alice, 'DELETE', '/account/notice/plusFailing'));
    expect(await noticeOf()).toBeNull();
    await expectError(start(), 400, 'bad_request');

    await stripe.change(subscription, { start: now() - 8 * DAY });
    await sql("update account.accounts set plus_seen_at = now() - interval '8 days'");
    expect(await plusOf()).toMatchObject({ isActive: false, payment: { state: 'failing' } });
    expect(await limitOf()).toBe(1);
    await stripe.change(subscription, { status: 'active' });
    expect(await plusOf()).toMatchObject({ isActive: true, payment: { state: 'renewing' } });
    expect(await noticeOf()).toBeNull();
  });

  it('解約して終わったときも、1度だけ知らせる。申し込みの画面を開いただけの人には、知らせない', async () => {
    await ok(start());
    await refresh();
    expect(await noticeOf()).toBeNull();
    const subscription = await subscribe();
    await stripe.change(subscription, { cancelAt: subscription.end });
    expect(await noticeOf()).toBeNull();
    await stripe.change(subscription, { end: now() - HOUR, cancelAt: now() - HOUR });
    await stripe.change(subscription, { status: 'canceled' });
    expect(await noticeOf()).toBe('plusEnded');
    await ok(ask(alice, 'DELETE', '/account/notice/plusEnded'));
    expect(await noticeOf()).toBeNull();
  });

  it('払ったことのない人には、支払いの管理の画面を開かない', async () => {
    await expectError(open('all'), 400, 'bad_request');
    await ok(start());
    await expectError(open('all'), 400, 'bad_request');
  });

  it('遅れて届いた古い答えは、新しい様子を上書きしない', async () => {
    const subscription = await subscribe();
    stripe.isTelling = false;
    await stripe.renew(subscription);
    await sql("update account.cards set asked_at = now() + interval '1 hour'");
    await refresh();
    expect((await plusOf()).payment?.at).toBe(iso(subscription.start));
  });

  it('Stripeの画面で人ごと消すと、支払いも消え、申し込み直せる', async () => {
    const { customer } = await subscribe();
    stripe.customers.delete(customer);
    await ok(ask(alice, 'POST', '/account/payments/refresh'));
    expect(await plusOf()).toMatchObject({ isActive: false, payment: null, hasReceipts: false });
    await subscribe();
    expect(await plusOf()).toMatchObject({ isActive: true });
  });

  it('二重に契約していたら、長く使えるほうに合わせ、運営する人に知らせる', async () => {
    const error = vi.spyOn(log, 'error');
    const first = await subscribe();
    const second = { ...first, id: 'sub_999', end: first.end + DAY };
    stripe.subscriptions.set(second.id, second);
    await refresh();
    expect((await plusOf()).payment?.at).toBe(iso(second.end));
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});

describe('クーポンと会費', () => {
  it('無料の間に申し込むと、その終わりから払い始める。それまでは、お金を取らない', async () => {
    const { plus } = await give(bob, 3);
    const freeUntil = Math.ceil(Date.parse(plus.endsAt ?? '') / 1000);
    const { url } = await ok(start(bob));
    const { params } = stripe.checkouts.get(last(url)) ?? {};
    expect(params?.get('subscription_data[trial_end]')).toBe(String(freeUntil));
    const day = new Date(freeUntil * 1000).toLocaleDateString('ja-JP', {
      timeZone: 'Asia/Tokyo',
      dateStyle: 'long',
    });
    expect(params?.get('custom_text[submit][message]')).toContain(`${day}までは無料です`);
    const subscription = await stripe.pay(last(url));
    expect(subscription?.status).toBe('trialing');
    expect(await plusOf(bob)).toMatchObject({
      isActive: true,
      endsAt: null,
      payment: { state: 'renewing', at: iso(freeUntil) },
    });
    // 続けて払う人には、終わりの知らせを出さない。
    await sql("update account.accounts set plus_until = now() + interval '3 days'");
    expect(await noticeOf(bob)).toBeNull();
  });

  it('無料の期間が、あと1日でも申し込める。Stripeの決まりで、払い始めは2日後になる', async () => {
    await give(bob, 1);
    await sql("update account.accounts set plus_until = now() + interval '1 day'");
    const { end } = await subscribe(bob);
    expect(Math.abs(end - (now() + 49 * HOUR))).toBeLessThan(60);
  });

  it('払っている間に使うと、次の引き落としが、nか月先になる。重ねても、そのあとに続く', async () => {
    const subscription = await subscribe();
    const paidUntil = subscription.end;
    const token = await coupon(3, { yen: 500 });
    const used = await ok(apply(alice, token));
    const next = await monthsAfter(paidUntil, 3);
    expect(used.plus).toMatchObject({
      isActive: true,
      endsAt: null,
      payment: { state: 'renewing', yen: 680, at: iso(next) },
    });
    expect(used.balanceYen).toBe(1_750);
    expect(subscription).toMatchObject({ status: 'trialing', end: next });
    // 2度押しても、1回分。
    await ok(apply(alice, token));
    expect(subscription.end).toBe(next);

    await give(alice, 1);
    expect(subscription.end).toBe(await monthsAfter(next, 1));
    // 無料の間に解約すると、もらった分の終わりまで使える。
    await stripe.change(subscription, { cancelAt: subscription.end });
    expect(await plusOf()).toMatchObject({
      endsAt: iso(subscription.end),
      payment: { state: 'canceling' },
    });
  });

  it('会費を払っている人も、12か月分までは重ねられる。超えるクーポンは、使わずに断る', async () => {
    const subscription = await subscribe();
    await give(alice, 12);
    const { end } = subscription;
    await expectError(apply(alice, await coupon(1)), 409, 'coupon_too_long');
    expect(subscription.end).toBe(end);
  });

  it('解約した人が使うと、払った期間のあとに続く。引き落としは、再開しない', async () => {
    const subscription = await subscribe();
    const paidUntil = subscription.end;
    await stripe.change(subscription, { cancelAt: paidUntil });
    const { plus } = await give(alice, 3);
    const endsAt = iso(await monthsAfter(paidUntil, 3));
    expect(plus).toMatchObject({ endsAt, payment: { state: 'canceling', at: iso(paidUntil) } });
    expect(subscription).toMatchObject({ status: 'active', cancelAt: paidUntil });
    await stripe.change(subscription, { status: 'canceled' });
    expect(await plusOf()).toMatchObject({ isActive: true, endsAt, payment: null });
  });

  it('解約を取り消すと、もらった無料の期間が終わるまで、引き落としを延ばす', async () => {
    const subscription = await subscribe();
    await stripe.change(subscription, { cancelAt: subscription.end });
    const { plus } = await give(alice, 3);
    await stripe.change(subscription, { cancelAt: null });
    expect(subscription).toMatchObject({ status: 'trialing' });
    expect((await plusOf()).payment).toEqual({ state: 'renewing', yen: 680, at: plus.endsAt });
  });

  it('クーポンを使うと、前に開いた申し込みの画面では払えない。払い終えていれば、そのあとに続く', async () => {
    const opened = last((await ok(start())).url);
    await give(alice, 1);
    await expect(stripe.pay(opened)).rejects.toThrow('もう払えません');

    await sql('update account.accounts set plus_until = null');
    stripe.isTelling = false;
    const subscription = await subscribe();
    const paidUntil = subscription.end;
    await give(alice, 1);
    expect(subscription.end).toBe(await monthsAfter(paidUntil, 1));
  });

  it('引き落とせていない人と、Stripeとつながらないときは、使わずに断る。あとから使える', async () => {
    const subscription = await subscribe();
    const token = await coupon(1, { yen: 500 });
    await stripe.renew(subscription, false);
    await expectError(apply(alice, token), 400, 'bad_request');
    await stripe.change(subscription, { status: 'active' });
    stripe.isDown = true;
    await expectError(apply(alice, token), 503, 'payment_unavailable');
    stripe.isDown = false;
    // 支払いの設定を外したサーバーでも、お金を取り続けたまま、無料にしたことにはしない。
    await expectError(
      call(alice, 'POST', '/account/coupons/apply', { token }),
      503,
      'payment_unavailable',
    );
    expect((await balanceOf(alice)).yen).toBe(1_250);
    const paidUntil = subscription.end;
    await ok(apply(alice, token));
    expect(subscription.end).toBe(await monthsAfter(paidUntil, 1));
    expect((await balanceOf(alice)).yen).toBe(1_750);
  });

  it('残高だけのクーポンは、会費に触らない', async () => {
    const subscription = await subscribe();
    const { end } = subscription;
    stripe.calls.length = 0;
    await ok(apply(alice, await coupon(0, { yen: 500 })));
    expect(stripe.calls).toEqual([]);
    expect(subscription.end).toBe(end);
  });
});

describe('AIの残高を買う', () => {
  it('払うと残高が増え、期限がない。同じ支払いからは、1度しか足さない', async () => {
    const { url } = await ok(deposit(1_000));
    const { params } = stripe.checkouts.get(last(url)) ?? {};
    expect(Object.fromEntries(params ?? [])).toMatchObject({
      mode: 'payment',
      'line_items[0][price_data][unit_amount]': '1000',
      'line_items[0][price_data][currency]': 'jpy',
      'payment_intent_data[receipt_email]': alice.email,
      success_url: `${PAGE}?payment=deposited#balance`,
      cancel_url: `${PAGE}#balance`,
    });
    const promised = params?.get('custom_text[submit][message]') ?? '';
    for (const part of [
      '1,000円を追加します',
      '今回限り',
      '期限はありません',
      'カードに返金します',
    ]) {
      expect(promised).toContain(part);
    }
    expect((await balanceOf(alice)).bought).toBe(0);

    await stripe.pay(last(url));
    await refresh();
    const body = eventBody('v1.checkout.session.completed', last(url), 'checkout.session');
    expect((await tell(body, sign(body))).status).toBe(204);
    expect(await balanceOf(alice)).toMatchObject({ yen: 2_250, bought: 1_000 });
    // 会費は払っていないので、Plusにはならない。
    expect(await plusOf()).toMatchObject({ isActive: false, hasReceipts: false });
    await stripe.pay(last((await ok(deposit(1_000))).url));
    expect((await balanceOf(alice)).bought).toBe(2_000);
  });

  it('知らせが届かなくても、画面に戻ると増える。払っていない画面の分は、増えない', async () => {
    stripe.isTelling = false;
    await ok(deposit(3_000));
    await stripe.pay(last((await ok(deposit(500))).url));
    expect((await balanceOf(alice)).bought).toBe(0);
    await refresh();
    expect((await balanceOf(alice)).bought).toBe(500);
  });

  it('決めた額しか買えない。残高を使わないサーバーでは買えない', async () => {
    await expectError(deposit(1), 400, 'bad_request');
    await expectError(deposit(700), 400, 'bad_request');
    const other = startApi({}, { ...settings(), AI_YEN_PER_USD: undefined });
    await expectError(
      call(alice, 'POST', '/account/payments/deposit', { yen: 500 }, other),
      400,
      'bad_request',
    );
    expect(stripe.checkouts.size).toBe(0);
  });

  it('使っていない分と合わせて、1万円までしか買えない', async () => {
    for (const yen of [3_000, 3_000, 3_000, 500])
      await stripe.pay(last((await ok(deposit(yen))).url));
    await expectError(deposit(1_000), 400, 'bad_request');
    // 画面をいくつ開いても、払えるのは最後の1つだけ。
    const first = last((await ok(deposit(500))).url);
    const second = last((await ok(deposit(500))).url);
    await expect(stripe.pay(first)).rejects.toThrow('もう払えません');
    await stripe.pay(second);
    await expectError(deposit(500), 400, 'bad_request');
    expect(await balanceOf(alice)).toMatchObject({ bought: 10_000 });
  });

  it('使われていない分の合計が、運営する人に見える。500万円に達したら、1度だけ知らせる', async () => {
    const error = vi.spyOn(log, 'error');
    const unused = () => ok(manage<UnusedBalance>('GET', '/balance/unused', undefined, admin));
    await give(bob, 1);
    await ok(apply(alice, await coupon(0, { yen: 3_000 })));
    await stripe.pay(last((await ok(deposit(1_000))).url));
    await stripe.pay(last((await ok(deposit(500, bob))).url));
    expect(await unused()).toEqual({ yen: 1_500 });
    // bobが499万9,000円を持ち、aliceは使い切ったことにする。
    await sql(
      `update account.credits set
         amount = case amount when 500000000 then 4999000000000 else amount end,
         remaining = case amount when 500000000 then 4999000000000 else 0 end
       where kind = 'deposit'`,
    );
    await sql(
      `insert into account.entries (id, person_id, credit_id, kind, yen)
       select gen_random_uuid(), c.person_id, c.id, 'use', c.remaining - sum(e.yen)
       from account.credits c join account.entries e on e.credit_id = c.id
       where c.kind = 'deposit' group by c.id`,
    );
    await stripe.pay(last((await ok(deposit(500))).url));
    expect(error).not.toHaveBeenCalled();
    await stripe.pay(last((await ok(deposit(500))).url));
    expect(error).toHaveBeenCalledOnce();
    await stripe.pay(last((await ok(deposit(500))).url));
    expect(error).toHaveBeenCalledOnce();
    expect(await unused()).toEqual({ yen: 5_000_500 });
    error.mockRestore();
  });

  it('ほかのサービスの支払いでは増えない。退会した人の分は、運営する人に知らせる', async () => {
    const error = vi.spyOn(log, 'error');
    const { url } = await ok(deposit(500));
    const checkout = stripe.checkouts.get(last(url));
    checkout?.params.set('metadata[app]', 'https://other.example.com');
    await stripe.pay(last(url));
    expect((await balanceOf(alice)).bought).toBe(0);
    expect(error).not.toHaveBeenCalled();

    await ok(ask(alice, 'DELETE', '/account'));
    checkout?.params.set('metadata[app]', URLS.account);
    const body = eventBody('v1.checkout.session.completed', last(url), 'checkout.session');
    expect((await tell(body, sign(body))).status).toBe(204);
    expect(error).toHaveBeenCalledOnce();
    // 言われたとおりに返せば、もう知らせない。
    await stripe.refund(stripe.chargeOf(last(url)), 500);
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});

describe('買った残高を返す', () => {
  /** 買って、お試しより先まで使い、買った分を減らす。 */
  async function buy(yen: number, used = 0, who = alice) {
    const checkout = last((await ok(deposit(yen, who))).url);
    await stripe.pay(checkout);
    if (used) {
      const { id } = await ok(ask<Me>(who, 'POST', '/session'));
      await spend(id, (TRIAL + used) / 250);
    }
    return stripe.chargeOf(checkout);
  }
  const TRIAL = 1_250;
  const bought = async () => (await balanceOf(alice)).bought;
  const changes = async () =>
    (
      await sql(
        `select kind, (yen / 1000000.0)::float8 as yen from account.entries
         where kind in ('refund', 'close') order by created_at, id`,
      )
    ).rows.map(({ kind, yen }) => [kind, yen]);

  it('Stripeの画面で返金すると、返した分だけ減る。使った分は減らせない', async () => {
    const charge = await buy(1_000, 300);
    expect(await bought()).toBe(700);
    await stripe.refund(charge, 200);
    expect(await bought()).toBe(500);
    // 同じ知らせが何度来ても、画面に戻っても、減るのは1度だけ。
    const body = eventBody('v1.charge.refunded', charge.id, 'charge');
    expect((await tell(body, sign(body))).status).toBe(204);
    await refresh();
    expect(await bought()).toBe(500);
    await stripe.refund(charge, 800);
    expect(await bought()).toBe(0);
    // 返したお金がカードから戻ってきたら、減らした分だけ戻す。
    await stripe.failRefund(charge);
    expect(await bought()).toBe(500);
    expect(await changes()).toEqual([
      ['refund', -200],
      ['refund', -500],
      ['refund', 500],
    ]);
  });

  it('カードの持ち主が異議を申し立てると、残りは使えなくなる。退けると、元に戻る', async () => {
    const charge = await buy(1_000, 300);
    const other = await buy(500);
    await stripe.dispute(charge, 'needs_response');
    expect(await bought()).toBe(500);
    await stripe.dispute(charge, 'won');
    expect(await bought()).toBe(1_200);
    await stripe.dispute(other, 'needs_response');
    await stripe.dispute(other, 'lost');
    expect(await bought()).toBe(700);
  });

  it('返した知らせのほうが、払った知らせより先に来ても、返した分は使えない', async () => {
    stripe.isTelling = false;
    const charge = await buy(1_000);
    await stripe.refund(charge, 1_000);
    await refresh();
    expect(await bought()).toBe(0);
  });

  it('会費など、ほかの支払いの返金には、何もしない', async () => {
    const error = vi.spyOn(log, 'error');
    await buy(500);
    const fee = { id: 'ch_900', payment: 'pi_900', yen: 680, refunds: [], dispute: null };
    stripe.charges.set(fee.id, fee);
    await stripe.refund(fee, 680);
    expect(await bought()).toBe(500);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('退会すると、買って使わなかった分が、払ったカードに戻る。もらった分は消える', async () => {
    const error = vi.spyOn(log, 'error');
    await subscribe();
    const first = await buy(1_000, 300.5);
    const second = await buy(500);
    await ok(apply(alice, await coupon(0, { yen: 1_000 })));
    // 払い終えたばかりで、知らせがまだ届いていない分も返す。
    stripe.isTelling = false;
    const third = await buy(3_000);
    stripe.isTelling = true;
    const preview = await ok(ask<Withdrawal>(alice, 'GET', '/account/withdrawal'));
    expect(preview).toMatchObject({ balanceYen: 2_199.5, returnedYen: 1_199 });
    await ok(ask(alice, 'DELETE', '/account'));
    const returned = [first, second, third].map(({ refunds }) => refunds.map(({ yen }) => yen));
    expect(returned).toEqual([[699], [500], [3_000]]);
    expect(await changes()).toEqual([
      ['refund', -699],
      ['refund', -500],
      ['refund', -3_000],
      ['close', -0.5],
      ['close', -1_000],
    ]);
    // 返したあとの知らせが届いても、返し忘れとはみなさない。カードに戻らなければ、運営する人に知らせる。
    const body = eventBody('v1.charge.refunded', first.id, 'charge');
    expect((await tell(body, sign(body))).status).toBe(204);
    expect(error).not.toHaveBeenCalled();
    await stripe.failRefund(first);
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });

  it('途中でつながらなくなったら退会せず、もう一度頼むと、残りだけを返す', async () => {
    const charge = await buy(1_000);
    stripe.isTelling = false;
    stripe.downAt = 'DELETE /v1/customers';
    await expectError(ask(alice, 'DELETE', '/account'), 503, 'payment_unavailable');
    expect(charge.refunds.map(({ yen }) => yen)).toEqual([1_000]);
    stripe.downAt = null;
    await ok(ask(alice, 'DELETE', '/account'));
    expect(charge.refunds.map(({ yen }) => yen)).toEqual([1_000]);
    expect(await changes()).toEqual([
      ['refund', -1_000],
      ['close', -TRIAL],
    ]);
  });

  it('Stripeに断られたら、退会を済ませて、運営する人に知らせる', async () => {
    const error = vi.spyOn(log, 'error');
    await buy(500);
    stripe.isRefusing = true;
    await ok(ask(alice, 'DELETE', '/account'));
    expect(error).toHaveBeenCalledOnce();
    expect(await changes()).toEqual([
      ['close', -TRIAL],
      ['close', -500],
    ]);
    error.mockRestore();
  });

  it('Stripeの画面で顧客を消してあっても、残高を返して退会できる', async () => {
    const charge = await buy(500);
    stripe.customers.clear();
    await ok(ask(alice, 'DELETE', '/account'));
    expect(charge.refunds.map(({ yen }) => yen)).toEqual([500]);
  });

  it('支払いの設定を外したサーバーでは、返せない残高を持つ人を、退会させない', async () => {
    await buy(500);
    await expectError(call(alice, 'DELETE', '/account'), 503, 'payment_unavailable');
    expect(await bought()).toBe(500);
  });
});

describe('Stripeからの知らせ', () => {
  it('署名の合わないもの、古いものは、受け取らない。Notesのアドレスでは答えない', async () => {
    const subscription = await subscribe();
    const body = eventBody('v1.customer.subscription.updated', subscription.id);
    stripe.calls.length = 0;
    expect((await tell(body, '')).status).toBe(400);
    expect((await tell(body, sign(body, 'whsec_other'))).status).toBe(400);
    expect((await tell(`${body} `, sign(body))).status).toBe(400);
    vi.useFakeTimers({ now: Date.now() + 10 * 60_000, toFake: ['Date'] });
    try {
      const signature = sign(body);
      vi.setSystemTime(Date.now() + 10 * 60_000);
      expect((await tell(body, signature)).status).toBe(400);
    } finally {
      vi.useRealTimers();
    }
    const headers = { 'Stripe-Signature': sign(body) };
    const elsewhere = await api.request(URLS.notes + EVENTS, { method: 'POST', body, headers });
    expect(elsewhere.status).toBe(404);
    expect(stripe.calls).toEqual([]);
    expect((await tell(body, sign(body))).status).toBe(204);
  });

  it('ほかのサービスの契約や、関わりのない知らせは、受け取るだけで何もしない', async () => {
    const error = vi.spyOn(log, 'error');
    const mine = await subscribe();
    const other = { ...mine, id: 'sub_900', customer: 'cus_900', metadata: { app: 'https://x' } };
    stripe.subscriptions.set(other.id, other);
    const send = async (type: string, id: string) => {
      const body = eventBody(type, id);
      return (await tell(body, sign(body))).status;
    };
    expect(await send('v1.customer.subscription.updated', other.id)).toBe(204);
    expect(await send('v1.invoice.paid', 'in_1')).toBe(204);
    expect(error).not.toHaveBeenCalled();
    // 自分の利用者のはずなのに見つからなければ、お金だけを取り続けていることになる。
    Object.assign(other.metadata, { app: URLS.account });
    expect(await send('v1.customer.subscription.updated', other.id)).toBe(204);
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });

  it('こちらの調子が悪ければ、失敗を返して、送り直してもらう', async () => {
    stripe.isTelling = false;
    const subscription = await subscribe();
    const body = eventBody('v1.customer.subscription.created', subscription.id);
    stripe.isDown = true;
    expect((await tell(body, sign(body))).status).toBe(503);
    stripe.isDown = false;
    expect((await tell(body, sign(body))).status).toBe(204);
    expect(await plusOf()).toMatchObject({ isActive: true });
  });
});

describe('退会と、利用の停止', () => {
  it('退会すると、支払いもすぐに終わり、Stripeからも消える', async () => {
    const subscription = await subscribe();
    const preview = await ok(ask<Withdrawal>(alice, 'GET', '/account/withdrawal'));
    expect(preview).toMatchObject({ plusUntil: null, isPaying: true });
    await ok(ask(alice, 'DELETE', '/account'));
    expect(subscription.status).toBe('canceled');
    expect([...stripe.customers.values()].map(({ isDeleted }) => isDeleted)).toEqual([true]);
    expect((await sql('select 1 from account.cards')).rows).toEqual([]);
  });

  it('払う画面を開いたまま退会しても、あとから払えない', async () => {
    const plus = last((await ok(start())).url);
    const buying = last((await ok(deposit(500))).url);
    await ok(ask(alice, 'DELETE', '/account'));
    await expect(stripe.pay(plus)).rejects.toThrow('もう払えません');
    await expect(stripe.pay(buying)).rejects.toThrow('もう払えません');
  });

  it('支払いを止められなければ、退会しない', async () => {
    const subscription = await subscribe();
    stripe.isDown = true;
    await expectError(ask(alice, 'DELETE', '/account'), 503, 'payment_unavailable');
    // 支払いの設定を外したサーバーでも、お金を取られ続ける人を残さない。
    await expectError(call(alice, 'DELETE', '/account'), 503, 'payment_unavailable');
    stripe.isDown = false;
    expect(subscription.status).toBe('active');
    expect(await plusOf()).toMatchObject({ isActive: true });
    await ok(ask(alice, 'DELETE', '/account'));
  });

  it('利用を止めた人からは、次のお金を取らない。払えていない人の契約は、すぐに終える', async () => {
    await give(bob, 1);
    await give(carol, 1);
    await sql('update account.accounts set plus_until = now()');
    const renewing = await subscribe(bob);
    const people = await ok(
      manage<PersonUsage[]>('POST', '/people/find', { view: 'ai', query: 'bob' }, admin),
    );
    expect(people).toMatchObject([{ plus: { endsAt: null } }]);
    await ok(stop(bob));
    expect(renewing).toMatchObject({ status: 'active', cancelAt: renewing.end });

    const failing = await subscribe(carol);
    await stripe.renew(failing, false);
    await ok(stop(carol));
    expect(failing.status).toBe('canceled');
  });

  it('払い終えたばかりで、知らせがまだ届いていない契約も、利用を止めると止まる', async () => {
    await give(bob, 1);
    await sql('update account.accounts set plus_until = now()');
    stripe.isTelling = false;
    const paid = await subscribe(bob);
    await ok(stop(bob));
    expect(paid).toMatchObject({ status: 'active', cancelAt: paid.end });
  });

  it('支払いを止められなくても、利用は止まり、運営する人にわかる', async () => {
    await give(bob, 1);
    await subscribe(bob);
    const { id } = await ok(ask<Me>(bob, 'POST', '/session'));
    stripe.isDown = true;
    const stopped = manage('PUT', `/people/${id}/stop`, { reason: '使いすぎ' }, admin);
    await expectError(stopped, 503, 'payment_unavailable');
    await expectError(ask(bob, 'POST', '/session'), 403, 'account_disabled');
  });

  /** 申し込みが、残高の持ち主の行を待っている間に、ほかの操作が済んだことにする。 */
  async function startDuring(change: string) {
    await ok(ask(alice, 'GET', '/account/balance'));
    const client = await database.openClient();
    try {
      await client.query('begin');
      await client.query(change);
      const starting = start();
      await until(async () => {
        const { rows } = await sql(
          `select 1 from pg_stat_activity
           where datname = current_database() and wait_event_type = 'Lock'`,
        );
        return rows.length > 0;
      }, '申し込みが待ち始める');
      await client.query('commit');
      return await starting;
    } finally {
      await client.end();
    }
  }

  it('申し込みの途中で退会した人を、Stripeに残さない', async () => {
    const closing = startDuring('update account.accounts set closed_at = now()');
    await expectError(closing, 400, 'bad_request');
    expect(stripe.customers.size).toBe(0);
  });

  it('申し込みの途中で利用を止められた人には、払う画面を開かない', async () => {
    await ok(start());
    const [first] = stripe.checkouts.values();
    const freezing = startDuring('update account.accounts set frozen_at = now()');
    await expectError(freezing, 400, 'bad_request');
    expect([...stripe.checkouts.values()]).toEqual([first]);
  });

  it('Stripeでの番号を残せなければ、作ったばかりの人を、Stripeからも消す', async () => {
    await sql('alter table account.cards add constraint broken check (false) not valid');
    try {
      await expectError(start(), 500, 'internal');
    } finally {
      await sql('alter table account.cards drop constraint broken');
    }
    expect([...stripe.customers.values()]).toMatchObject([{ isDeleted: true }]);
    await ok(start());
  });
});

describe('設定', () => {
  const base = {
    AUTH_PROJECT_ID: 'p',
    AUTH_API_KEY: 'k',
    AUTH_DOMAIN: 'd',
    SYNC_URL: 'ws://localhost/sync',
  };
  const card = {
    STRIPE_SECRET_KEY: 'rk_test_1',
    STRIPE_WEBHOOK_SECRET: 'whsec_1',
    STRIPE_PORTAL: 'bpc_1',
  };
  const read = (more: NodeJS.ProcessEnv) => parseServerEnv({ ...base, ...more });

  it('半端な設定では、起動しない', () => {
    expect(read({ STRIPE_SECRET_KEY: '' }).STRIPE_SECRET_KEY).toBeUndefined();
    expect(read(card)).toMatchObject({ PLUS_YEN: 680 });
    for (const name of Object.keys(card)) {
      expect(() => read({ ...card, [name]: '' }), name).toThrow('そろえて');
    }
    expect(() => read({ ...card, PLUS_YEN: '9.8' })).toThrow();
  });

  it('本物のカードで払ってもらうなら、特定商取引法に基づく表記が要る', () => {
    const live = { ...card, STRIPE_SECRET_KEY: 'rk_live_1' };
    expect(() => read(live)).toThrow('DISCLOSURE_URL');
    expect(read({ ...live, DISCLOSURE_URL: 'https://example.com' })).toBeDefined();
  });

  it('本番では、Stripeの代役を使えない。間違えた鍵を、エラーに書かない', () => {
    const standIn = { ...card, STRIPE_API_URL: 'http://127.0.0.1:1', NODE_ENV: 'production' };
    expect(() => read(standIn)).toThrow('STRIPE_API_URL');
    expect(() => parseAdminEnv(standIn)).toThrow('STRIPE_API_URL');
    try {
      read({ ...card, STRIPE_SECRET_KEY: 'secret-value' });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain('secret-value');
    }
  });
});
