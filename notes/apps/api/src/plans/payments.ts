import { type PaymentPage, PLAN_NAMES } from '@brainoid/contract';
import { and, eq, lte, sql } from 'drizzle-orm';
import type Stripe from 'stripe';
import { holdUser } from '../auth/users.ts';
import type { Database, Queryable } from '../db/client.ts';
import { cardPayments, planGrants, users } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { log } from '../log.ts';
import { findPayment, planOf } from './plans.ts';
import {
  type Card,
  isGone,
  PRODUCT,
  readSubscription,
  type Subscription,
  withStripe,
} from './stripe.ts';

/**
 * カードでの支払い。申し込み、カードの変更、解約の画面は、どれもStripeが出す。カードの番号は、ここを通らない。
 *
 * だれがいつまで払ったかは、いつもStripeに聞き直して決める（refreshPayment）。知らせの中身は使わないので、
 * 知らせが前後しても、2度届いても、届かなくて画面から戻ったときに聞いても、同じ結果になる。
 */

const FAILED = 'いまは、支払いの画面を開けません。少し待ってから、もう一度試してください';
/** 申し込みの画面を開いておける時間。料金を変えたときに、古い料金の画面が残り続けないようにする。 */
const CHECKOUT_SECONDS = 60 * 60;

/** 領収書を送るメールアドレスは、なければ、申し込みの画面で聞かれる。 */
type Payer = { id: string; email: string | null };

// ---- Stripeの様子を写す ----

/** Stripeに聞き直して、支払いの様子と、AIプランの期限を書き直す。何度呼んでもよい。 */
export async function refreshPayment(
  db: Database,
  card: Card,
  userId: string,
  message = FAILED,
): Promise<void> {
  const [known] = await db
    .select({
      customerId: cardPayments.customerId,
      askedAt: sql<string>`clock_timestamp()::text`,
    })
    .from(cardPayments)
    .where(eq(cardPayments.userId, userId));
  if (!known) return;
  const { customerId } = known;
  const customer = await withStripe(message, () => readCustomer(card, customerId));
  const isThis = and(eq(cardPayments.userId, userId), eq(cardPayments.customerId, customerId));
  const isPaid = and(eq(planGrants.userId, userId), eq(planGrants.isPaid, true));

  await db.transaction(async (tx) => {
    // 退会（auth/withdrawal.ts）と同じく、利用者の行から先に押さえる。逆だと、互いに待ち合ってしまう。
    const isHere = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .for('no key update');
    if (!isHere.length) return;
    if (!customer) {
      const dropped = await tx.delete(cardPayments).where(isThis).returning();
      if (dropped.length) await tx.delete(planGrants).where(isPaid);
      return;
    }
    const { current } = customer;
    const askedAt = sql`${known.askedAt}::timestamptz`;
    const written = await tx
      .update(cardPayments)
      .set({
        askedAt,
        state: current?.state ?? null,
        yen: current?.yen ?? null,
        at: current?.at ?? null,
        since: current?.since ?? null,
        // 終わったあとも、払ったことがある印として残す。
        ...(current && { subscriptionId: current.id }),
      })
      .where(and(isThis, lte(cardPayments.askedAt, askedAt)))
      .returning({ userId: cardPayments.userId });
    // あとから聞いた答えが、もう入っている。
    if (!written.length) return;
    await tx.delete(planGrants).where(isPaid);
    if (current) {
      await tx.insert(planGrants).values({ userId, isPaid: true, endsAt: current.usableUntil });
    }
  });
}

/** 次に払うはずの日を過ぎても、知らせが届いていなければ、聞き直す。払った人が、無料プランに戻ったままにならないようにする。 */
export async function catchUp(db: Database, card: Card, userId: string): Promise<void> {
  const row = await findPayment(db, userId);
  if (!row?.at || row.at > new Date()) return;
  // 聞けなくても、前に聞いたときの様子は見せられる。
  await refreshPayment(db, card, userId).catch((error: unknown) => {
    if (!(error instanceof AppError)) throw error;
  });
}

/** この人の、いまの契約。Stripeから消えた人ならnull。 */
async function readCustomer(
  { stripe }: Card,
  customerId: string,
): Promise<{ current: Subscription | null } | null> {
  const customer = await stripe.customers
    .retrieve(customerId, { expand: ['subscriptions'] })
    .catch((error: unknown) => {
      if (isGone(error)) return null;
      throw error;
    });
  if (!customer || customer.deleted) return null;
  const going = (customer.subscriptions?.data ?? []).flatMap((one) => readSubscription(one) ?? []);
  if (going.length > 1) {
    log.error(
      { customerId, subscriptions: going.map(({ id }) => id) },
      '1人が、カードで2つ以上契約しています。Stripeの画面で、余分な契約を解約して返金してください',
    );
  }
  going.sort((a, b) => b.usableUntil.getTime() - a.usableUntil.getTime());
  return { current: going[0] ?? null };
}

/** Stripeからの知らせを受け取る。うまくいかなければ失敗を返し、Stripeにあとで送り直してもらう。 */
export async function receiveEvent(
  db: Database,
  card: Card,
  body: string,
  signature: string,
): Promise<void> {
  const event = readEvent(card, body, signature);
  if (!event.type.startsWith('v1.customer.subscription.')) return;
  const about = 'related_object' in event ? event.related_object : null;
  const id = about && 'id' in about ? about.id : null;
  if (typeof id !== 'string') return;
  const subscription = await withStripe(FAILED, () => card.stripe.subscriptions.retrieve(id));
  const customerId =
    typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id;
  const [payer] = await db
    .select({ userId: cardPayments.userId })
    .from(cardPayments)
    .where(eq(cardPayments.customerId, customerId));
  if (payer) return refreshPayment(db, card, payer.userId);
  // 同じStripeのアカウントを、ほかのサービスやdevも使っているかもしれない。自分のものだけを見る。
  if (subscription.metadata.app === card.appUrl && readSubscription(subscription)) {
    log.error({ customerId }, 'カードで払い続けているのに、利用者が見つかりません');
  }
}

function readEvent(card: Card, body: string, signature: string): Stripe.V2.Core.EventNotification {
  try {
    return card.stripe.parseEventNotification(body, signature, card.webhookSecret);
  } catch {
    throw new AppError('bad_request', 'Stripeからの知らせだと、確かめられません');
  }
}

// ---- 申し込みと解約 ----

/** 申し込みの画面を開く。支払いが済むまでは、何も変わらない。 */
export async function startPayment(db: Database, card: Card, user: Payer): Promise<PaymentPage> {
  // 前に開いた画面で払い終えたことが、まだ伝わっていないかもしれない。
  await refreshPayment(db, card, user.id);
  if ((await findPayment(db, user.id))?.state) {
    throw new AppError(
      'bad_request',
      'もう、カードで申し込んでいます。画面を読み込み直してください',
    );
  }
  if ((await planOf(db, user.id)).plan === 'ai') {
    throw new AppError('bad_request', 'いまのAIプランの期間が終わってから、申し込んでください');
  }
  return withStripe(FAILED, async () => {
    const customer = await openCustomer(db, card, user);
    return db.transaction((tx) => openCheckout(tx, card, user.id, customer));
  });
}

/** 申し込みの画面を作る。利用を止められた人や、退会した人の画面が、あとから開かないように、行を押さえて作る。 */
async function openCheckout(
  tx: Queryable,
  card: Card,
  userId: string,
  customer: string,
): Promise<PaymentPage> {
  await holdUser(tx, userId, 'no key update');
  // 2つの画面で払って、二重に契約しないようにする。
  await closeCheckouts(card, customer);
  const about = { app: card.appUrl, userId };
  const { url } = await card.stripe.checkout.sessions.create({
    mode: 'subscription',
    customer,
    locale: 'ja',
    allowed_payment_method_types: ['card'],
    wallet_options: { link: { display: 'never' } },
    adaptive_pricing: { enabled: false },
    line_items: [
      {
        quantity: 1,
        price_data: {
          product: PRODUCT,
          currency: 'jpy',
          unit_amount: card.plan.yen,
          tax_behavior: 'inclusive',
          recurring: { interval: 'month' },
        },
      },
    ],
    subscription_data: { billing_mode: { type: 'flexible' }, metadata: about },
    custom_text: { submit: { message: conditions(card) } },
    metadata: about,
    expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_SECONDS,
    success_url: returnUrl(card, 'started'),
    cancel_url: `${card.appUrl}/account#plan`,
  });
  if (!url) throw new Error('申し込みの画面のURLがありません');
  return { url };
}

/** 払うボタンの横に出す。特定商取引法が、申し込みの最後の画面に求めるもの。 */
const conditions = ({ plan: { yen, times, disclosureUrl } }: Card) =>
  [
    `今日${yen.toLocaleString('ja-JP')}円（税込）を払い、そのあとも解約するまで、1か月ごとに同じ金額が自動で引き落とされます。1年続けると、目安で${(yen * 12).toLocaleString('ja-JP')}円です。`,
    `毎月使えるAIの量が、${times ? `${PLAN_NAMES.free}の${times}倍に` : ''}増えます。払うと、すぐに使えます。使った分は、引き落としの日ごとに0に戻ります。`,
    'Brainoid Notesのアカウントの画面から、いつでも解約できます。解約しても、払った月の終わりまで使えます。途中で解約した分の返金はありません。',
    ...(disclosureUrl ? [`[特定商取引法に基づく表記](${disclosureUrl})`] : []),
  ].join('\n\n');

const returnUrl = ({ appUrl }: Card, payment: 'started' | 'changed') =>
  `${appUrl}/account?payment=${payment}#plan`;

/** 解約、カードの変更、領収書の画面を開く。 */
export async function openPayment(
  db: Database,
  card: Card,
  userId: string,
  to: 'all' | 'cancel',
): Promise<PaymentPage> {
  const row = await findPayment(db, userId);
  if (!row?.subscriptionId) {
    throw new AppError(
      'bad_request',
      'カードで払ったことがありません。画面を読み込み直してください',
    );
  }
  const { customerId, subscriptionId, state } = row;
  const { url } = await withStripe(FAILED, () =>
    card.stripe.billingPortal.sessions.create({
      customer: customerId,
      configuration: card.portal,
      locale: 'ja',
      return_url: returnUrl(card, 'changed'),
      ...(to === 'cancel' &&
        state && {
          flow_data: {
            type: 'subscription_cancel',
            subscription_cancel: { subscription: subscriptionId },
            after_completion: {
              type: 'redirect',
              redirect: { return_url: returnUrl(card, 'changed') },
            },
          },
        }),
    }),
  );
  return { url };
}

/** この人の、Stripeでの番号。なければ作る。退会と重なって、Stripeにだけ人が残らないように、行を押さえて作る。 */
async function openCustomer(
  db: Database,
  { stripe, appUrl }: Card,
  { id: userId, email }: Payer,
): Promise<string> {
  let created: string | null = null;
  try {
    return await db.transaction(async (tx) => {
      await holdUser(tx, userId, 'no key update');
      const known = await findPayment(tx, userId);
      if (known) return known.customerId;
      const { id } = await stripe.customers.create({
        ...(email && { email }),
        metadata: { app: appUrl, userId },
      });
      created = id;
      await tx.insert(cardPayments).values({ userId, customerId: id });
      return id;
    });
  } catch (error) {
    // 番号を残せなければ、あとから消せなくなる。作ったばかりのものを、その場で消す。
    if (created) await withStripe(FAILED, () => stripe.customers.del(created as string));
    throw error;
  }
}

/** 開いたままの申し込みの画面を、払えなくする。 */
async function closeCheckouts({ stripe }: Card, customer: string): Promise<void> {
  for await (const { id } of stripe.checkout.sessions.list({ customer, status: 'open' })) {
    await stripe.checkout.sessions.expire(id);
  }
}

// ---- ほかの操作で、支払いを終わらせる ----

/** 利用を止めた人から、次のお金を取らないようにする。払った月は、そのまま終わりまで残る。 */
export async function stopRenewing(db: Database, card: Card | null, userId: string): Promise<void> {
  const row = await findPayment(db, userId);
  if (!row) return;
  const message =
    '利用は止めましたが、カードの支払いを止められませんでした。もう一度押してもだめなら、Stripeの画面で、この人の契約を解約してください';
  if (!card) {
    if (row.state) throw new AppError('payment_unavailable', message);
    return;
  }
  await withStripe(message, () => closeCheckouts(card, row.customerId));
  // 払い終えたばかりで、知らせがまだ届いていない契約も止める。新しい画面は、もう開かない（openCheckout）。
  await refreshPayment(db, card, userId, message);
  const { subscriptionId, state } = (await findPayment(db, userId)) ?? {};
  if (!subscriptionId) return;
  await withStripe(message, async () => {
    if (state === 'renewing') {
      await card.stripe.subscriptions.update(subscriptionId, { cancel_at: 'min_period_end' });
    }
    // 払えていない人は、すぐに終える。残すと、Stripeが引き落としを試し続ける。
    if (state === 'failing') await card.stripe.subscriptions.cancel(subscriptionId);
  });
  await refreshPayment(db, card, userId, message);
}

/**
 * 退会する人の支払いを、すぐに終わらせ、Stripeの顧客を、メールアドレスとカードごと消す。
 * 払った記録はStripeに残り、請求書には、払ったときのメールアドレスも残る。
 */
export async function endPayment(db: Queryable, card: Card | null, userId: string): Promise<void> {
  const row = await findPayment(db, userId);
  if (!row) return;
  const message =
    'カードの支払いを止められなかったので、退会していません。少し待ってから、もう一度試してください';
  if (!card) {
    if (row.state) throw new AppError('payment_unavailable', message);
    return;
  }
  await withStripe(message, async () => {
    try {
      await closeCheckouts(card, row.customerId);
      await card.stripe.customers.del(row.customerId);
    } catch (error) {
      if (!isGone(error)) throw error;
    }
  });
}
