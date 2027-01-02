import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Stripe from 'stripe';

/**
 * 試験で使う、Stripeの代役。このサービスが呼ぶ分だけを、覚えて返す。
 * 払う画面と、解約の画面も持つので、ブラウザで通しで試せる（account/test/browser/payments.e2e.ts）。
 *
 * STRIPE_MOCK_URLに、Stripeが配っているstripe-mockのURLを入れると、送った項目が仕様に合うかも確かめる。
 */

export const WEBHOOK_SECRET = 'whsec_stand_in';
export const PORTAL = 'bpc_stand_in';
const MONTH = 30 * 24 * 60 * 60;
const now = () => Math.floor(Date.now() / 1000);

interface Subscription {
  id: string;
  customer: string;
  status: Stripe.Subscription.Status;
  yen: number;
  start: number;
  end: number;
  /** 申し込んだ日。期間は、この日から1か月ずつ数える。 */
  anchor: number;
  cancelAt: number | null;
  metadata: Record<string, string>;
}
interface Checkout {
  id: string;
  customer: string;
  mode: string;
  status: 'open' | 'complete' | 'expired';
  /** 送られてきた項目そのまま。 */
  params: URLSearchParams;
  payment: string | null;
}
/** 1回だけの支払いの、払い終えたお金。返した分と、異議申し立ても持つ。 */
interface Charge {
  id: string;
  payment: string;
  yen: number;
  refunds: { id: string; yen: number; status: string }[];
  dispute: { id: string; status: string } | null;
}
interface Portal {
  id: string;
  customer: string;
  params: URLSearchParams;
}
type Deliver = (body: string, signature: string) => Promise<unknown>;

/** 送る項目の `metadata[app]` などを、まとめて取り出す。 */
const metadataIn = (params: URLSearchParams, prefix: string) =>
  Object.fromEntries(
    [...params].flatMap(([name, value]) => {
      const key = name.startsWith(`${prefix}[`) && name.slice(prefix.length + 1, -1);
      return key ? [[key, value]] : [];
    }),
  );

export class StripeStandIn {
  readonly customers = new Map<string, { email: string | null; isDeleted: boolean }>();
  readonly subscriptions = new Map<string, Subscription>();
  readonly checkouts = new Map<string, Checkout>();
  readonly charges = new Map<string, Charge>();
  readonly portals = new Map<string, Portal>();
  /** 届いた頼みごと。例：「POST /v1/customers」 */
  readonly calls: string[] = [];
  /** Stripeの仕様に合わなかったもの。 */
  readonly mistakes: string[] = [];
  /** trueの間は、何を頼まれても失敗する。 */
  isDown = false;
  /** この頼みごとだけが失敗する。例：「DELETE /v1/customers」 */
  downAt: string | null = null;
  /** trueの間は、返金を断る。 */
  isRefusing = false;
  /** falseの間は、知らせを送らない。 */
  isTelling = true;
  private readonly deliver: Deliver;
  private readonly server: Server;
  private count = 0;

  constructor(deliver: Deliver) {
    this.deliver = deliver;
    this.server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const params = new URLSearchParams(Buffer.concat(chunks).toString());
      const url = new URL(request.url ?? '/', this.url);
      const method = request.method ?? 'GET';
      if (!url.pathname.startsWith('/v1/')) {
        const page = await this.show(method, url.pathname, params);
        response.writeHead(page.location ? 303 : 200, {
          'Content-Type': 'text/html; charset=utf-8',
          ...(page.location && { Location: page.location }),
        });
        response.end(page.html);
        return;
      }
      const call = `${method} ${url.pathname}`;
      this.calls.push(call);
      const wrong = await findMistake(method, `${url.pathname}${url.search}`, params);
      if (wrong) this.mistakes.push(wrong);
      const isDown = this.isDown || (this.downAt !== null && call.startsWith(this.downAt));
      const [status, body] = isDown
        ? [500, { error: { type: 'api_error', message: '止まっています' } }]
        : this.answer(method, url, params);
      response.writeHead(status, { 'Content-Type': 'application/json', 'Request-Id': 'req_1' });
      response.end(JSON.stringify(body));
    });
  }

  listen(port = 0): Promise<void> {
    return new Promise((resolve) => this.server.listen(port, '127.0.0.1', resolve));
  }
  close(): Promise<void> {
    return new Promise((resolve) => {
      this.server.close(() => resolve());
      this.server.closeAllConnections();
    });
  }
  get url(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  clear(): void {
    const { customers, subscriptions, checkouts, charges, portals } = this;
    for (const all of [customers, subscriptions, checkouts, charges, portals]) all.clear();
    this.calls.length = 0;
    this.isDown = false;
    this.downAt = null;
    this.isRefusing = false;
    this.isTelling = true;
  }

  // ---- 人やStripeがすること ----

  /** 画面で払う。1回だけの支払い（残高）なら、契約はできない。 */
  async pay(checkoutId: string): Promise<Subscription | null> {
    const checkout = this.checkouts.get(checkoutId);
    if (checkout?.status !== 'open') throw new Error('この画面では、もう払えません');
    checkout.status = 'complete';
    const { params, customer } = checkout;
    if (checkout.mode === 'payment') {
      checkout.payment = this.nextId('pi');
      const id = this.nextId('ch');
      this.charges.set(id, {
        id,
        payment: checkout.payment,
        yen: yenOf(params),
        refunds: [],
        dispute: null,
      });
      await this.send('v1.checkout.session.completed', 'checkout.session', checkout.id);
      return null;
    }
    const freeUntil = Number(params.get('subscription_data[trial_end]') ?? 0);
    const subscription: Subscription = {
      id: this.nextId('sub'),
      customer,
      status: freeUntil ? 'trialing' : 'active',
      yen: yenOf(params),
      start: now(),
      end: freeUntil || now() + MONTH,
      anchor: freeUntil || now(),
      cancelAt: null,
      metadata: metadataIn(params, 'subscription_data[metadata]'),
    };
    this.subscriptions.set(subscription.id, subscription);
    await this.tell(subscription, 'created');
    return subscription;
  }

  /** 画面で払ったときの、お金。 */
  chargeOf(checkoutId: string): Charge {
    const payment = this.checkouts.get(checkoutId)?.payment;
    const charge = [...this.charges.values()].find((one) => one.payment === payment);
    if (!charge) throw new Error('まだ払っていません');
    return charge;
  }

  /** 運営する人が、Stripeの画面で返金する。 */
  async refund(charge: Charge, yen: number): Promise<void> {
    charge.refunds.push({ id: this.nextId('re'), yen, status: 'succeeded' });
    await this.send('v1.charge.refunded', 'charge', charge.id);
  }

  /** 返金が、カードの会社から戻ってくる。 */
  async failRefund({ refunds }: Charge): Promise<void> {
    const last = refunds.at(-1);
    if (!last) throw new Error('返金がありません');
    last.status = 'failed';
    await this.send('v1.refund.failed', 'refund', last.id);
  }

  /** カードの持ち主が、支払いに異議を申し立てる。結果が出たら、もう一度呼ぶ。 */
  async dispute(charge: Charge, status: 'needs_response' | 'won' | 'lost'): Promise<void> {
    const what = charge.dispute ? 'closed' : 'created';
    charge.dispute = { id: charge.dispute?.id ?? this.nextId('dp'), status };
    await this.send(`v1.charge.dispute.${what}`, 'dispute', charge.dispute.id);
  }

  /** 契約を変えて、知らせる。 */
  async change(subscription: Subscription, change: Partial<Subscription>): Promise<void> {
    Object.assign(subscription, change);
    await this.tell(subscription, subscription.status === 'canceled' ? 'deleted' : 'updated');
  }

  /** 次の月に進める。引き落とせなくても、期間は先に進む。 */
  async renew(subscription: Subscription, isPaid = true): Promise<void> {
    await this.change(subscription, {
      start: subscription.end,
      end: subscription.end + MONTH,
      status: isPaid ? 'active' : 'past_due',
    });
  }

  tell({ id }: Subscription, what: 'created' | 'updated' | 'deleted'): Promise<void> {
    return this.send(`v1.customer.subscription.${what}`, 'subscription', id);
  }

  private async send(type: string, about: About, id: string) {
    if (!this.isTelling) return;
    const body = eventBody(type, id, about);
    await this.deliver(body, sign(body));
  }

  // ---- APIの代わり ----

  private nextId(kind: string): string {
    this.count += 1;
    return `${kind}_${this.count}`;
  }

  private answer(method: string, url: URL, params: URLSearchParams): [number, unknown] {
    const [, , group = '', ...rest] = url.pathname.split('/');
    const path = `${method} ${group}/${rest.map((part) => (/_\d+$/.test(part) ? ':id' : part)).join('/')}`;
    const id = rest.find((part) => /_\d+$/.test(part)) ?? '';
    const customer = this.customers.get(id);
    const subscription = this.subscriptions.get(id);
    const checkout = this.checkouts.get(id);
    const charges = [...this.charges.values()];
    const asked = charges.filter(
      (one) =>
        one.id === url.searchParams.get('charge') ||
        one.payment === url.searchParams.get('payment_intent'),
    );
    switch (path) {
      case 'POST customers/': {
        const added = this.nextId('cus');
        this.customers.set(added, { email: params.get('email'), isDeleted: false });
        return [200, { id: added, object: 'customer' }];
      }
      case 'GET customers/:id': {
        if (!customer) return missing;
        if (customer.isDeleted) return [200, { id, object: 'customer', deleted: true }];
        const going = [...this.subscriptions.values()].filter(
          (one) => one.customer === id && one.status !== 'canceled',
        );
        const subscriptions = { object: 'list', has_more: false, data: going.map(toStripe) };
        return [200, { id, object: 'customer', subscriptions }];
      }
      case 'DELETE customers/:id': {
        if (!customer || customer.isDeleted) return missing;
        customer.isDeleted = true;
        for (const one of this.subscriptions.values()) {
          if (one.customer !== id) continue;
          one.status = 'canceled';
          void this.tell(one, 'deleted');
        }
        return [200, { id, object: 'customer', deleted: true }];
      }
      case 'GET subscriptions/:id':
        return subscription ? [200, toStripe(subscription)] : missing;
      case 'POST subscriptions/:id': {
        if (!subscription) return missing;
        if (params.get('cancel_at') === 'min_period_end') subscription.cancelAt = subscription.end;
        const freeUntil = Number(params.get('trial_end') ?? 0);
        if (freeUntil) {
          if (freeUntil <= now() || params.get('proration_behavior') !== 'none') return invalid;
          Object.assign(subscription, {
            status: 'trialing',
            start: now(),
            end: freeUntil,
            anchor: freeUntil,
          });
        }
        return [200, toStripe(subscription)];
      }
      case 'DELETE subscriptions/:id': {
        if (!subscription) return missing;
        subscription.status = 'canceled';
        return [200, toStripe(subscription)];
      }
      case 'POST checkout/sessions': {
        const owner = params.get('customer') ?? '';
        if (this.customers.get(owner)?.isDeleted !== false) return missing;
        // Stripeの決まり。無料の期間は、48時間より先までにしか、できない。
        const freeUntil = Number(params.get('subscription_data[trial_end]') ?? Infinity);
        if (freeUntil < now() + 48 * 60 * 60) return invalid;
        const added = this.nextId('cs');
        const mode = params.get('mode') ?? '';
        const opened: Checkout = {
          id: added,
          customer: owner,
          mode,
          status: 'open',
          params,
          payment: null,
        };
        this.checkouts.set(added, opened);
        return [200, { ...sessionOf(opened), url: `${this.url}/pay/${added}` }];
      }
      case 'GET checkout/sessions/:id':
        return checkout ? [200, sessionOf(checkout)] : missing;
      case 'GET checkout/sessions': {
        const of = url.searchParams.get('customer');
        if (of && !this.customers.has(of)) return missing;
        const matches = (name: string, value: string | null) =>
          !url.searchParams.has(name) || url.searchParams.get(name) === value;
        const found = [...this.checkouts.values()].filter(
          (one) =>
            matches('customer', one.customer) &&
            matches('status', one.status) &&
            matches('payment_intent', one.payment),
        );
        return listOf(found.map(sessionOf));
      }
      case 'POST checkout/sessions/:id/expire': {
        if (checkout?.status !== 'open') return missing;
        checkout.status = 'expired';
        return [200, { id, object: 'checkout.session' }];
      }
      case 'GET charges/':
        return listOf(asked.map(chargeToStripe));
      case 'GET charges/:id': {
        const charge = this.charges.get(id);
        return charge ? [200, chargeToStripe(charge)] : missing;
      }
      case 'GET refunds/':
        return listOf(asked.flatMap(refundsOf));
      case 'GET refunds/:id': {
        const refund = charges.flatMap(refundsOf).find((one) => one.id === id);
        return refund ? [200, refund] : missing;
      }
      case 'POST refunds/': {
        const charge = this.charges.get(params.get('charge') ?? '');
        const yen = Number(params.get('amount'));
        if (!charge) return missing;
        // Stripeの決まり。払った額より多くは返せず、異議を申し立てられた支払いは返せない。
        if (this.isRefusing || charge.dispute || returnedOf(charge) + yen > charge.yen) {
          return invalid;
        }
        void this.refund(charge, yen);
        return [200, refundsOf(charge).at(-1)];
      }
      case 'GET disputes/':
        return listOf(asked.flatMap(disputesOf));
      case 'GET disputes/:id': {
        const dispute = charges.flatMap(disputesOf).find((one) => one.id === id);
        return dispute ? [200, dispute] : missing;
      }
      case 'POST billing_portal/sessions': {
        const owner = params.get('customer') ?? '';
        if (this.customers.get(owner)?.isDeleted !== false) return missing;
        const added = this.nextId('bps');
        this.portals.set(added, { id: added, customer: owner, params });
        return [
          200,
          { id: added, object: 'billing_portal.session', url: `${this.url}/portal/${added}` },
        ];
      }
      default:
        throw new Error(`代役が知らない頼みごと：${path}`);
    }
  }

  // ---- 画面の代わり ----

  private async show(
    method: string,
    path: string,
    params: URLSearchParams,
  ): Promise<{ html: string; location?: string }> {
    const [, kind, id = ''] = path.split('/');
    if (kind === 'pay') {
      const sent = this.checkouts.get(id)?.params ?? new URLSearchParams();
      if (method === 'POST') {
        await this.pay(id);
        return { html: '', location: sent.get('success_url') ?? '' };
      }
      const isOnce = sent.get('mode') === 'payment';
      return {
        html: `<title>支払い</title><h1>${isOnce ? '' : '月'}${yenOf(sent)}円</h1>
          <p>${sent.get('custom_text[submit][message]')}</p>
          <form method="post"><button>払う</button></form>
          <a href="${sent.get('cancel_url')}">戻る</a>`,
      };
    }
    const portal = this.portals.get(id);
    const back = portal?.params.get('return_url') ?? '';
    const subscription = [...this.subscriptions.values()].findLast(
      (one) => one.customer === portal?.customer,
    );
    if (method === 'POST' && subscription) {
      await this.change(subscription, {
        cancelAt: params.get('do') === 'cancel' ? subscription.end : null,
      });
      return { html: '', location: back };
    }
    const isCanceling = Boolean(subscription?.cancelAt);
    return {
      html: `<title>支払いの管理</title><h1>支払いの管理</h1>
        <form method="post"><button name="do" value="${isCanceling ? 'resume' : 'cancel'}">
          ${isCanceling ? '契約を続ける' : '契約を解約する'}</button></form>
        <a href="${back}">戻る</a>`,
    };
  }
}

const yenOf = (params: URLSearchParams) =>
  Number(params.get('line_items[0][price_data][unit_amount]'));

const listOf = (data: object[]): [number, unknown] => [
  200,
  { object: 'list', has_more: false, data },
];

const returnedOf = ({ refunds }: Charge) =>
  refunds.reduce((sum, { yen, status }) => sum + (status === 'failed' ? 0 : yen), 0);
const chargeToStripe = (charge: Charge) => ({
  id: charge.id,
  object: 'charge',
  status: 'succeeded',
  amount: charge.yen,
  amount_refunded: returnedOf(charge),
  disputed: Boolean(charge.dispute),
  payment_intent: charge.payment,
});
const refundsOf = ({ id: charge, payment, refunds }: Charge) =>
  refunds.map(({ id, yen, status }) => ({
    id,
    object: 'refund',
    amount: yen,
    status,
    charge,
    payment_intent: payment,
  }));
const disputesOf = ({ id: charge, payment, yen, dispute }: Charge) =>
  dispute ? [{ ...dispute, object: 'dispute', amount: yen, charge, payment_intent: payment }] : [];

const sessionOf = ({ id, mode, status, params, payment }: Checkout) => ({
  id,
  object: 'checkout.session',
  mode,
  status,
  payment_status: status === 'complete' ? 'paid' : 'unpaid',
  payment_intent: payment,
  amount_total: yenOf(params),
  currency: 'jpy',
  metadata: metadataIn(params, 'metadata'),
});

const invalid: [number, unknown] = [
  400,
  { error: { type: 'invalid_request_error', code: 'parameter_invalid_integer', message: '誤り' } },
];
const missing: [number, unknown] = [
  404,
  { error: { type: 'invalid_request_error', code: 'resource_missing', message: 'ありません' } },
];

const toStripe = (one: Subscription) => ({
  id: one.id,
  object: 'subscription',
  customer: one.customer,
  status: one.status,
  billing_cycle_anchor: one.anchor,
  cancel_at: one.cancelAt,
  cancel_at_period_end: false,
  metadata: one.metadata,
  items: {
    object: 'list',
    data: [
      {
        current_period_start: one.start,
        current_period_end: one.end,
        price: { currency: 'jpy', unit_amount: one.yen },
      },
    ],
  },
});

const PATHS = {
  subscription: 'subscriptions',
  'checkout.session': 'checkout/sessions',
  charge: 'charges',
  refund: 'refunds',
  dispute: 'disputes',
};
type About = keyof typeof PATHS;
/** Stripeが送ってくる知らせ。何が起きたかと、どの契約か、どの支払いかだけが入っている。 */
export const eventBody = (type: string, id: string, about: About = 'subscription') =>
  JSON.stringify({
    id: 'evt_1',
    object: 'v2.core.event',
    type,
    created: new Date().toISOString(),
    livemode: false,
    related_object: {
      id,
      type: about,
      url: `/v1/${PATHS[about]}/${id}`,
    },
  });
export const sign = (body: string, secret = WEBHOOK_SECRET) =>
  new Stripe('sk_test_stand_in').webhooks.generateTestHeaderString({ payload: body, secret });

async function findMistake(
  method: string,
  path: string,
  params: URLSearchParams,
): Promise<string | null> {
  const mock = process.env.STRIPE_MOCK_URL;
  if (!mock) return null;
  const response = await fetch(`${mock}${path}`, {
    method,
    headers: { Authorization: 'Bearer sk_test_123' },
    ...(method === 'POST' && { body: params }),
  });
  return response.ok ? null : `${method} ${path} ${await response.text()}`;
}
