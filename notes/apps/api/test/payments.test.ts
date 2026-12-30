import type {
  AccountPlan,
  CreatedCoupon,
  Me,
  PaymentPage,
  PublicConfig,
  UsedCoupon,
  Withdrawal,
} from '@brainoid/contract';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseServerEnv } from '../src/env.ts';
import { log } from '../src/log.ts';
import {
  alice,
  bob,
  call,
  carol,
  database,
  expectError,
  ok,
  type Person,
  startApi,
  useApi,
} from './setup.ts';
import { eventBody, PORTAL, StripeStandIn, sign, WEBHOOK_SECRET } from './stripe-stand-in.ts';

useApi();

const APP_URL = 'https://notes.example.com';
const DAY = 24 * 60 * 60;
let api: ReturnType<typeof startApi>;
const tell = async (body: string, signature: string) =>
  api.request('/api/stripe/events', {
    method: 'POST',
    body,
    headers: { 'Stripe-Signature': signature },
  });
const stripe = new StripeStandIn(tell);
const settings = () => ({
  APP_URL,
  STRIPE_SECRET_KEY: 'rk_test_stand_in',
  STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
  STRIPE_PORTAL: PORTAL,
  STRIPE_API_URL: stripe.url,
  AI_PLAN_YEN: 980,
  DISCLOSURE_URL: 'https://example.com/tokushoho',
});

beforeAll(async () => {
  await stripe.listen();
  api = startApi({}, settings());
});
beforeEach(async () => {
  stripe.clear();
  await ok(call(alice, 'POST', '/session'));
});
afterEach(() => expect(stripe.mistakes).toEqual([]));
afterAll(() => stripe.close());

const ask = <T>(who: Person | null, method: string, path: string, body?: unknown) =>
  call<T>(who, method, path, body, api);
const planOf = (who = alice) => ok(ask<AccountPlan>(who, 'GET', '/account/plan'));
const start = (who = alice) => ask<PaymentPage>(who, 'POST', '/account/payment/start');
const open = (to: 'all' | 'cancel', who = alice) =>
  ask<PaymentPage>(who, 'POST', '/account/payment/open', { to });
const refresh = (who = alice) => ok(ask<AccountPlan>(who, 'POST', '/account/payment/refresh'));
const last = (url: string) => url.split('/').at(-1) ?? '';
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
/** 使える期限は、画面に出す日付より長いことがあるので、行を直に見る。 */
const usableUntil = async () =>
  (await database.pool.query('select ends_at from plan_grants where is_paid')).rows.map(
    ({ ends_at }) => (ends_at as Date).toISOString(),
  );

async function subscribe(who = alice) {
  return stripe.pay(last((await ok(start(who))).url));
}
async function giveCoupon(who: Person, months: number | null = 1) {
  const { token } = await ok(
    ask<CreatedCoupon>(alice, 'POST', '/admin/coupons', { memo: '', months, people: 5 }),
  );
  return ask<UsedCoupon>(who, 'POST', '/coupons/apply', { token });
}

describe('カードで申し込む', () => {
  it('払うと、すぐにAIプランになり、次に払う日がわかる', async () => {
    const { cardPlan } = await ok(ask<PublicConfig>(null, 'GET', '/config'));
    expect(cardPlan).toEqual({
      yen: 980,
      times: 4,
      disclosureUrl: 'https://example.com/tokushoho',
      isTest: true,
    });
    const { url } = await ok(start());
    expect(await planOf()).toMatchObject({ plan: 'free', payment: null, hasReceipts: false });

    const { params } = stripe.checkouts.get(last(url)) ?? {};
    expect(Object.fromEntries(params ?? [])).toMatchObject({
      mode: 'subscription',
      locale: 'ja',
      'line_items[0][price_data][unit_amount]': '980',
      'line_items[0][price_data][currency]': 'jpy',
      'line_items[0][price_data][tax_behavior]': 'inclusive',
      'line_items[0][price_data][recurring][interval]': 'month',
      success_url: `${APP_URL}/account?payment=started#plan`,
      cancel_url: `${APP_URL}/account#plan`,
    });
    // 特定商取引法が、最後の画面に求めるもの。
    const promised = params?.get('custom_text[submit][message]') ?? '';
    for (const part of ['980円（税込）', '1か月ごと', 'いつでも解約', '返金はありません']) {
      expect(promised).toContain(part);
    }

    const subscription = await stripe.pay(last(url));
    expect(subscription.metadata.app).toBe(APP_URL);
    expect(await planOf()).toMatchObject({
      plan: 'ai',
      endsAt: null,
      payment: { state: 'renewing', yen: 980, at: iso(subscription.end) },
      hasReceipts: true,
    });
    expect([...stripe.customers.values()]).toEqual([{ email: alice.email, isDeleted: false }]);
  });

  it('知らせが届かなくても、画面に戻ったときと、次に払う日を過ぎたときに、聞き直す', async () => {
    stripe.isTelling = false;
    const subscription = await subscribe();
    expect(await planOf()).toMatchObject({ plan: 'free' });
    expect(await refresh()).toMatchObject({ plan: 'ai', payment: { state: 'renewing' } });

    await stripe.renew(subscription);
    await database.pool.query("update card_payments set at = now() - interval '1 second'");
    stripe.isDown = true;
    expect(await planOf()).toMatchObject({ plan: 'ai' });
    stripe.isDown = false;
    expect(await planOf()).toMatchObject({ payment: { at: iso(subscription.end) } });
  });

  it('申し込みの画面をいくつ開いても、払えるのは最後の1つだけ', async () => {
    const first = last((await ok(start())).url);
    const second = last((await ok(start())).url);
    await expect(stripe.pay(first)).rejects.toThrow('もう払えません');
    await stripe.pay(second);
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
  });

  it('Stripeとつながらなければ、断って、何も変えない', async () => {
    stripe.isDown = true;
    await expectError(start(), 503, 'payment_unavailable');
    expect(await planOf()).toMatchObject({ plan: 'free' });
    stripe.isDown = false;
    await subscribe();
    expect(await planOf()).toMatchObject({ plan: 'ai' });
  });

  it('料金を変えても、前に申し込んだ人の料金は変わらない', async () => {
    const subscription = await subscribe();
    api = startApi({}, { ...settings(), AI_PLAN_YEN: 1280 });
    try {
      await stripe.renew(subscription);
      expect((await planOf()).payment?.yen).toBe(980);
      await ok(giveCoupon(bob));
      await database.pool.query('update plan_grants set ends_at = now() where not is_paid');
      expect((await subscribe(bob)).yen).toBe(1280);
    } finally {
      api = startApi({}, settings());
    }
  });

  it('設定のないサーバーでは、申し込めない', async () => {
    expect((await ok(call<PublicConfig>(null, 'GET', '/config'))).cardPlan).toBeNull();
    await expectError(call(alice, 'POST', '/account/payment/start'), 503, 'payment_unavailable');
    expect(await ok(call(alice, 'GET', '/account/plan'))).toMatchObject({ payment: null });
  });
});

describe('続ける、やめる', () => {
  it('毎月延びる。知らせが少し遅れても、使える', async () => {
    const subscription = await subscribe();
    expect(await usableUntil()).toEqual([iso(subscription.end + 7 * DAY)]);
    await stripe.renew(subscription);
    expect(await usableUntil()).toEqual([iso(subscription.end + 7 * DAY)]);
    expect((await planOf()).payment).toMatchObject({ at: iso(subscription.end) });
  });

  it('解約すると、払った期間の終わりまで使える。取り消すと、続く', async () => {
    const subscription = await subscribe();
    const { url } = await ok(open('cancel'));
    expect(Object.fromEntries(stripe.portals.get(last(url))?.params ?? [])).toMatchObject({
      configuration: PORTAL,
      return_url: `${APP_URL}/account?payment=changed#plan`,
      'flow_data[type]': 'subscription_cancel',
      'flow_data[subscription_cancel][subscription]': subscription.id,
    });
    await stripe.change(subscription, { cancelAt: subscription.end });
    const endsAt = iso(subscription.end);
    expect(await planOf()).toMatchObject({
      plan: 'ai',
      endsAt,
      payment: { state: 'canceling', at: endsAt },
    });
    expect(await usableUntil()).toEqual([endsAt]);

    await stripe.change(subscription, { cancelAt: null });
    expect(await planOf()).toMatchObject({ endsAt: null, payment: { state: 'renewing' } });

    await stripe.change(subscription, { status: 'canceled' });
    expect(await planOf()).toMatchObject({ plan: 'free', payment: null, hasReceipts: true });
    // 領収書は、あとからも見られる。申し込み直すこともできる。
    const receipts = await ok(open('cancel'));
    expect(stripe.portals.get(last(receipts.url))?.params.has('flow_data[type]')).toBe(false);
    await subscribe();
    expect(await planOf()).toMatchObject({ plan: 'ai', payment: { state: 'renewing' } });
  });

  it('引き落とせないと、7日だけ使えて、そのあと無料プランに戻る。払えると、元に戻る', async () => {
    const subscription = await subscribe();
    await stripe.renew(subscription, false);
    const until = iso(subscription.start + 7 * DAY);
    expect(await planOf()).toMatchObject({ plan: 'ai', payment: { state: 'failing', at: until } });
    expect(await usableUntil()).toEqual([until]);
    await expectError(start(), 400, 'bad_request');

    await stripe.change(subscription, { start: subscription.start - 40 * DAY });
    expect(await planOf()).toMatchObject({ plan: 'free', payment: { state: 'failing' } });
    await stripe.change(subscription, { status: 'active' });
    expect(await planOf()).toMatchObject({ plan: 'ai', payment: { state: 'renewing' } });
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
    await database.pool.query("update card_payments set asked_at = now() + interval '1 hour'");
    expect((await refresh()).payment?.at).toBe(iso(subscription.start));
  });

  it('Stripeの画面で人ごと消すと、支払いも消え、申し込み直せる', async () => {
    const { customer } = await subscribe();
    stripe.customers.delete(customer);
    expect(await refresh()).toMatchObject({ plan: 'free', payment: null, hasReceipts: false });
    await subscribe();
    expect(await planOf()).toMatchObject({ plan: 'ai' });
  });

  it('二重に契約していたら、長く使えるほうに合わせ、運営する人に知らせる', async () => {
    const error = vi.spyOn(log, 'error');
    const first = await subscribe();
    const second = { ...first, id: 'sub_999', end: first.end + DAY };
    stripe.subscriptions.set(second.id, second);
    expect((await refresh()).payment?.at).toBe(iso(second.end));
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});

describe('Stripeからの知らせ', () => {
  it('署名の合わないもの、古いものは、受け取らない', async () => {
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
    other.metadata = { app: APP_URL };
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
    expect(await planOf()).toMatchObject({ plan: 'ai' });
  });
});

describe('クーポン、退会、利用の停止', () => {
  it('クーポンの期間中は申し込めない。終わると、申し込める', async () => {
    await ok(giveCoupon(bob));
    await expectError(start(bob), 400, 'bad_request');
    await database.pool.query('update plan_grants set ends_at = now()');
    await subscribe(bob);
    expect(await planOf(bob)).toMatchObject({ plan: 'ai', payment: { state: 'renewing' } });
  });

  it('払っている間はクーポンを使えない。解約すると、払った期間のあとに続く', async () => {
    const subscription = await subscribe();
    await expectError(giveCoupon(alice), 400, 'bad_request');
    await stripe.change(subscription, { cancelAt: subscription.end });
    const { endsAt } = await ok(giveCoupon(alice));
    expect(Date.parse(endsAt ?? '')).toBeGreaterThan(subscription.end * 1000 + 27 * DAY * 1000);
    expect(await planOf()).toMatchObject({ plan: 'ai', endsAt, payment: { state: 'canceling' } });
    await stripe.change(subscription, { status: 'canceled' });
    expect(await planOf()).toMatchObject({ plan: 'ai', endsAt, payment: null });
  });

  it('退会すると、支払いもすぐに終わり、Stripeからも消える', async () => {
    const subscription = await subscribe();
    const preview = await ok(ask<Withdrawal>(alice, 'GET', '/account/withdrawal'));
    expect(preview.isPaying).toBe(true);
    await ok(ask(alice, 'DELETE', '/account'));
    expect(subscription.status).toBe('canceled');
    expect([...stripe.customers.values()].map(({ isDeleted }) => isDeleted)).toEqual([true]);
    const { rows } = await database.pool.query('select 1 from card_payments');
    expect(rows).toEqual([]);
  });

  it('申し込みの画面を開いたまま退会しても、あとから払えない', async () => {
    const checkout = last((await ok(start())).url);
    await ok(ask(alice, 'DELETE', '/account'));
    await expect(stripe.pay(checkout)).rejects.toThrow('もう払えません');
  });

  it('支払いを止められなければ、退会しない', async () => {
    const subscription = await subscribe();
    stripe.isDown = true;
    await expectError(ask(alice, 'DELETE', '/account'), 503, 'payment_unavailable');
    // 支払いの設定を外したサーバーでも、お金を取られ続ける人を残さない。
    await expectError(call(alice, 'DELETE', '/account'), 503, 'payment_unavailable');
    stripe.isDown = false;
    expect(subscription.status).toBe('active');
    expect(await planOf()).toMatchObject({ plan: 'ai' });
    await ok(ask(alice, 'DELETE', '/account'));
  });

  it('利用を止めた人からは、次のお金を取らない。払えていない人の契約は、すぐに終える', async () => {
    await ok(giveCoupon(bob));
    await ok(giveCoupon(carol));
    await database.pool.query('update plan_grants set ends_at = now()');
    const stop = async (who: Person) => {
      const { id } = await ok(ask<Me>(who, 'POST', '/session'));
      return ask(alice, 'PUT', `/admin/people/${id}/stop`, { reason: '使いすぎ' });
    };
    const renewing = await subscribe(bob);
    await ok(stop(bob));
    expect(renewing).toMatchObject({ status: 'active', cancelAt: renewing.end });

    const failing = await subscribe(carol);
    await stripe.renew(failing, false);
    await ok(stop(carol));
    expect(failing.status).toBe('canceled');
  });

  it('支払いを止められなくても、利用は止まり、運営する人にわかる', async () => {
    await ok(giveCoupon(bob));
    await database.pool.query('update plan_grants set ends_at = now()');
    await subscribe(bob);
    const { id } = await ok(ask<Me>(bob, 'POST', '/session'));
    stripe.isDown = true;
    const stopped = ask(alice, 'PUT', `/admin/people/${id}/stop`, { reason: '使いすぎ' });
    await expectError(stopped, 503, 'payment_unavailable');
    await expectError(ask(bob, 'POST', '/session'), 403, 'account_disabled');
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
    APP_URL,
    STRIPE_SECRET_KEY: 'rk_test_1',
    STRIPE_WEBHOOK_SECRET: 'whsec_1',
    STRIPE_PORTAL: 'bpc_1',
    AI_PLAN_YEN: '980',
  };
  const read = (more: NodeJS.ProcessEnv) => parseServerEnv({ ...base, ...more });

  it('半端な設定では、起動しない', () => {
    expect(read({ APP_URL, STRIPE_SECRET_KEY: '' }).STRIPE_SECRET_KEY).toBeUndefined();
    expect(read(card).AI_PLAN_YEN).toBe(980);
    for (const name of Object.keys(card)) {
      expect(() => read({ ...card, [name]: '' }), name).toThrow('そろえて');
    }
    expect(() => read({ ...card, AI_PLAN_YEN: '9.8' })).toThrow();
  });

  it('本物のカードで払ってもらうなら、特定商取引法に基づく表記が要る', () => {
    const live = { ...card, STRIPE_SECRET_KEY: 'rk_live_1' };
    expect(() => read(live)).toThrow('DISCLOSURE_URL');
    expect(read({ ...live, DISCLOSURE_URL: 'https://example.com' })).toBeDefined();
  });

  it('本番では、Stripeの代役を使えない。間違えた鍵を、エラーに書かない', () => {
    const standIn = { ...card, STRIPE_API_URL: 'http://127.0.0.1:1', NODE_ENV: 'production' };
    expect(() => read(standIn)).toThrow('STRIPE_API_URL');
    try {
      read({ ...card, STRIPE_SECRET_KEY: 'secret-value' });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain('secret-value');
    }
  });
});
