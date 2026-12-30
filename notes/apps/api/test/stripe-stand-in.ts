import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Stripe from 'stripe';

/**
 * 試験で使う、Stripeの代役。このサービスが呼ぶ分だけを、覚えて返す。
 * 払う画面と、解約の画面も持つので、ブラウザで通しで試せる（e2e/payments.e2e.ts）。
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
  status: 'open' | 'complete' | 'expired';
  /** 送られてきた項目そのまま。 */
  params: URLSearchParams;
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
  readonly portals = new Map<string, Portal>();
  /** 届いた頼みごと。例：「POST /v1/customers」 */
  readonly calls: string[] = [];
  /** Stripeの仕様に合わなかったもの。 */
  readonly mistakes: string[] = [];
  /** trueの間は、何を頼まれても失敗する。 */
  isDown = false;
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
      this.calls.push(`${method} ${url.pathname}`);
      const wrong = await findMistake(method, `${url.pathname}${url.search}`, params);
      if (wrong) this.mistakes.push(wrong);
      const [status, body] = this.isDown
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
    for (const all of [this.customers, this.subscriptions, this.checkouts, this.portals]) {
      all.clear();
    }
    this.calls.length = 0;
    this.isDown = false;
    this.isTelling = true;
  }

  // ---- 人やStripeがすること ----

  /** 申し込みの画面で払う。 */
  async pay(checkoutId: string): Promise<Subscription> {
    const checkout = this.checkouts.get(checkoutId);
    if (checkout?.status !== 'open') throw new Error('この画面では、もう払えません');
    checkout.status = 'complete';
    const { params, customer } = checkout;
    const subscription: Subscription = {
      id: this.nextId('sub'),
      customer,
      status: 'active',
      yen: Number(params.get('line_items[0][price_data][unit_amount]')),
      start: now(),
      end: now() + MONTH,
      anchor: now(),
      cancelAt: null,
      metadata: metadataIn(params, 'subscription_data[metadata]'),
    };
    this.subscriptions.set(subscription.id, subscription);
    await this.tell(subscription, 'created');
    return subscription;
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

  async tell({ id }: Subscription, what: 'created' | 'updated' | 'deleted'): Promise<void> {
    if (!this.isTelling) return;
    const body = eventBody(`v1.customer.subscription.${what}`, id);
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
        const added = this.nextId('cs');
        this.checkouts.set(added, { id: added, customer: owner, status: 'open', params });
        return [200, { id: added, object: 'checkout.session', url: `${this.url}/pay/${added}` }];
      }
      case 'GET checkout/sessions': {
        const open = [...this.checkouts.values()].filter(
          (one) =>
            one.customer === url.searchParams.get('customer') &&
            one.status === url.searchParams.get('status'),
        );
        return [
          200,
          { object: 'list', has_more: false, data: open.map((one) => ({ id: one.id })) },
        ];
      }
      case 'POST checkout/sessions/:id/expire': {
        if (checkout?.status !== 'open') return missing;
        checkout.status = 'expired';
        return [200, { id, object: 'checkout.session' }];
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
      const yen = sent.get('line_items[0][price_data][unit_amount]');
      return {
        html: `<title>申し込み</title><h1>月${yen}円</h1>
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

/** Stripeが送ってくる知らせ。何が起きたかと、どの契約かだけが入っている。 */
export const eventBody = (type: string, subscriptionId: string) =>
  JSON.stringify({
    id: 'evt_1',
    object: 'v2.core.event',
    type,
    created: new Date().toISOString(),
    livemode: false,
    related_object: {
      id: subscriptionId,
      type: 'subscription',
      url: `/v1/subscriptions/${subscriptionId}`,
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
