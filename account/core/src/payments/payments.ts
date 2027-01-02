import { DEPOSIT_MAX, type PaymentPage, type PaymentReturn } from '@brainoid/account-contract';
import { and, eq, inArray, lte, sql } from 'drizzle-orm';
import type Stripe from 'stripe';
import { depositsOf, grant, returnedFrom, setReturned, unusedDeposits } from '../balance/people.ts';
import { accounts, credits } from '../balance/schema.ts';
import type { Queryable } from '../database.ts';
import { addPlus } from '../plus/plus.ts';
import { cards } from './schema.ts';
import {
  ask,
  BALANCE_PRODUCT,
  type Card,
  type Cashier,
  isGone,
  isRefused,
  PaymentError,
  PLUS_PRODUCT,
  readReturned,
  readSubscription,
  type Subscription,
} from './stripe.ts';

/**
 * カードでの支払い。会費（Brainoid Plus）の申し込みと解約、AIの残高の購入。
 * 払う画面も、解約の画面も、Stripeが出す。カードの番号は、ここを通らない。
 *
 * だれが何を払ったかは、いつもStripeに聞き直して決める。知らせの中身は使わないので、
 * 知らせが前後しても、2度届いても、届かなくて画面から戻ったときに聞いても、同じ結果になる。
 *
 * クーポンでもらった無料の期間は、ここの側（accounts.plusUntil）が持つ。続けて払う人の次の支払日は、
 * いつも、それより後ろにする。無料の期間が残っている人から、お金を取らないため。
 */

const FAILED = '現在、支払いの画面を開けません。しばらく待ってから、もう一度試してください';
/** 払う画面を開いておける時間。会費を変えたときに、古い会費の画面が残り続けないようにする。 */
const CHECKOUT_SECONDS = 60 * 60;
/** Stripeの申し込みの画面は、48時間より先の日からしか、払い始めにできない。画面を作る間の分を足す。 */
const FIRST_PAYMENT_HOURS = 49;
/** 画面から戻ったときに、払い終えたかを確かめる、新しいほうからの数。 */
const RECENT_CHECKOUTS = 20;
/** 使われていない残高が、全員でこの額（円）に達したら、運営する人に知らせる。法律の届け出が要る1,000万円の、半分。 */
const UNUSED_NOTICE = 5_000_000;

/** 領収書を送るメールアドレスは、なければ、払う画面で聞かれる。 */
export interface Payer {
  personId: string;
  email: string | null;
}

const findCard = async (db: Queryable, personId: string) =>
  (await db.select().from(cards).where(eq(cards.personId, personId)))[0];

/** この人の支払いを、1つずつ順に進める。利用の停止（freezeAccount）も退会（closeAccount）も、終わるまで待つ。 */
async function holdPerson(tx: Queryable, personId: string) {
  const [person] = await tx
    .select()
    .from(accounts)
    .where(eq(accounts.personId, personId))
    .for('no key update');
  return person;
}

/** 払う画面が、利用を止められた人や、退会した人に、あとから開かないようにする。 */
async function holdPayer(tx: Queryable, personId: string) {
  const person = await holdPerson(tx, personId);
  if (!person || person.frozenAt || person.closedAt) {
    throw new PaymentError('refused', '現在、支払いができません。画面を再読み込みしてください');
  }
  return person;
}

// ---- Stripeの様子を写す ----

/** Stripeに聞き直して、会費の支払いの様子を書き直す。何度呼んでもよい。 */
export async function refreshPayment(
  db: Queryable,
  cashier: Cashier,
  personId: string,
  message = FAILED,
): Promise<void> {
  const [known] = await db
    .select({ customerId: cards.customerId, askedAt: sql<string>`clock_timestamp()::text` })
    .from(cards)
    .where(eq(cards.personId, personId));
  if (!known) return;
  const customer = await ask(cashier, message, () => readCustomer(cashier, known.customerId));
  await db.transaction(async (tx) => {
    if (!(await holdPerson(tx, personId))) return;
    if (!customer) {
      await tx.delete(cards).where(isCustomer(personId, known.customerId));
      return;
    }
    const isWritten = await write(tx, personId, known, customer.current);
    if (isWritten) await postpone(tx, cashier, personId, customer.current, message);
  });
}

const isCustomer = (personId: string, customerId: string) =>
  and(eq(cards.personId, personId), eq(cards.customerId, customerId));

/** 聞いた答えを書く。あとから聞いた答えが、もう入っていれば、何もしない。 */
async function write(
  tx: Queryable,
  personId: string,
  known: { customerId: string; askedAt: string },
  current: Subscription | null,
): Promise<boolean> {
  const askedAt = sql`${known.askedAt}::timestamptz`;
  const written = await tx
    .update(cards)
    .set({
      askedAt,
      state: current?.state ?? null,
      // 終わったあとも、いつ終わったかと、払ったことがある印は残す。
      at:
        current?.at ??
        sql`case when ${cards.at} < now() then ${cards.at} when ${cards.at} >= now() then now() end`,
      usableUntil: current?.usableUntil ?? null,
      ...(current && { subscriptionId: current.id, yen: current.yen }),
    })
    .where(and(isCustomer(personId, known.customerId), lte(cards.askedAt, askedAt)))
    .returning({ personId: cards.personId });
  return written.length > 0;
}

/** 無料の期間が残っていれば、次の支払日を、その終わりまで延ばす。その間は、お金がかからない。 */
async function postpone(
  tx: Queryable,
  cashier: Cashier,
  personId: string,
  current: Subscription | null,
  message: string,
): Promise<void> {
  if (current?.state !== 'renewing') return;
  const [person] = await tx
    .select({ plusUntil: accounts.plusUntil })
    .from(accounts)
    .where(eq(accounts.personId, personId));
  // Stripeの日時は秒までなので、切り上げる。
  const freeUntil = Math.ceil((person?.plusUntil?.getTime() ?? 0) / 1000);
  if (freeUntil * 1000 <= Math.max(current.at.getTime(), Date.now())) return;
  const updated = await ask(cashier, message, () =>
    cashier.stripe.subscriptions.update(current.id, {
      trial_end: freeUntil,
      // もう払った分は、期間の中に入っている。返金も、追加の請求もしない。
      proration_behavior: 'none',
    }),
  );
  const [known] = await tx
    .select({ customerId: cards.customerId, askedAt: sql<string>`clock_timestamp()::text` })
    .from(cards)
    .where(eq(cards.personId, personId));
  if (known) await write(tx, personId, known, readSubscription(updated));
}

/** 次に払うはずの日を過ぎても、知らせが届いていなければ、聞き直す。払った人が、無料に戻ったままにならないようにする。 */
export async function catchUp(db: Queryable, cashier: Cashier, personId: string): Promise<void> {
  const row = await findCard(db, personId);
  if (!row?.state || !row.at || row.at > new Date()) return;
  // 聞けなくても、前に聞いたときの様子は見せられる。
  await refreshPayment(db, cashier, personId).catch((error: unknown) => {
    if (!(error instanceof PaymentError)) throw error;
  });
}

/** この人の、いまの契約。Stripeから消えた人ならnull。 */
async function readCustomer(
  { stripe, report }: Cashier,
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
    report(
      { customerId, subscriptions: going.map(({ id }) => id) },
      '1人の利用者が、カードで2つ以上契約しています。Stripeの画面で、重複した契約を解約して返金してください',
    );
  }
  going.sort((a, b) => b.usableUntil.getTime() - a.usableUntil.getTime());
  return { current: going[0] ?? null };
}

/** 買った残高のもと。払った画面の番号で見分ける。 */
const SOURCE = 'stripe:';
const sourceOf = (checkout: string) => `${SOURCE}${checkout}`;

const idOf = (one: string | { id: string } | null) => (typeof one === 'string' ? one : one?.id);

/** 払い終えた残高を足し、返したお金があれば減らす。同じ支払いからは、1度しか足さない。 */
async function receiveDeposit(
  db: Queryable,
  cashier: Cashier,
  { id, mode, payment_status, payment_intent, metadata, amount_total: yen }: Checkout,
  message = FAILED,
): Promise<void> {
  const personId = metadata?.personId;
  const payment = idOf(payment_intent);
  // 同じStripeのアカウントを、ほかのサービスやdevも使っているかもしれない。自分のものだけを見る。
  if (mode !== 'payment' || payment_status !== 'paid' || metadata?.app !== cashier.accountUrl) {
    return;
  }
  if (!personId || !yen || !payment) return;
  const deposit = { personId, source: sourceOf(id) };
  await db.transaction(async (tx) => {
    const person = await holdPerson(tx, personId);
    // 押さえてから聞く。先に聞くと、その間に返したお金を、返していないことにしてしまう。
    const returned = await ask(cashier, message, () => readReturned(cashier, payment));
    if (!person || person.closedAt) {
      if (returned.yen >= ((await returnedFrom(tx, deposit)) ?? yen)) return;
      cashier.report(
        { checkout: id },
        '退会した人への返金が完了していません。Stripeの画面でこの支払いを確認し、返金してください',
      );
      return;
    }
    const isAdded = await grant(tx, { ...deposit, kind: 'deposit', yen });
    await setReturned(tx, deposit, returned.yen);
    const unused = isAdded ? await unusedDeposits(tx) : 0;
    if (unused >= UNUSED_NOTICE && unused - yen < UNUSED_NOTICE) {
      cashier.report(
        { unused },
        '未使用の残高が500万円に達しました。3月末または9月末に1,000万円を超えると、財務局への届け出が必要です',
      );
    }
  });
}
type Checkout = Stripe.Checkout.Session;

/** 画面から戻ったときに、知らせを待たずに、買った残高を足す。 */
export async function receiveDeposits(
  db: Queryable,
  cashier: Cashier,
  personId: string,
  message = FAILED,
): Promise<void> {
  const row = await findCard(db, personId);
  if (!row) return;
  const { data } = await ask(cashier, message, () =>
    cashier.stripe.checkout.sessions.list({
      customer: row.customerId,
      status: 'complete',
      limit: RECENT_CHECKOUTS,
    }),
  );
  const known = await db
    .select({ source: credits.source })
    .from(credits)
    .where(
      and(
        eq(credits.personId, personId),
        inArray(
          credits.source,
          data.map(({ id }) => sourceOf(id)),
        ),
      ),
    );
  const isKnown = new Set(known.map(({ source }) => source));
  for (const session of data) {
    if (!isKnown.has(sourceOf(session.id))) await receiveDeposit(db, cashier, session, message);
  }
}

/** 返金や、カードの持ち主の異議申し立てがあったのは、どの支払いか。ほかの知らせならnull。 */
async function readReturnedPayment({ stripe }: Card, type: string, id: string) {
  const read = async () => {
    if (type === 'v1.charge.refunded') return stripe.charges.retrieve(id);
    if (type.startsWith('v1.charge.dispute.')) return stripe.disputes.retrieve(id);
    return type.startsWith('v1.refund.') ? stripe.refunds.retrieve(id) : null;
  };
  return idOf((await read())?.payment_intent ?? null) ?? null;
}

/** Stripeからの知らせを受け取る。うまくいかなければ失敗を返し、Stripeにあとで送り直してもらう。 */
export async function receiveEvent(
  db: Queryable,
  card: Card,
  body: string,
  signature: string,
): Promise<void> {
  const event = readEvent(card, body, signature);
  const about = 'related_object' in event ? event.related_object : null;
  const id = about && 'id' in about ? about.id : null;
  if (typeof id !== 'string') return;
  if (event.type === 'v1.checkout.session.completed') {
    const session = await ask(card, FAILED, () => card.stripe.checkout.sessions.retrieve(id));
    return receiveDeposit(db, card, session);
  }
  const payment = await ask(card, FAILED, () => readReturnedPayment(card, event.type, id));
  if (payment) {
    const { data } = await ask(card, FAILED, () =>
      card.stripe.checkout.sessions.list({ payment_intent: payment }),
    );
    for (const session of data) await receiveDeposit(db, card, session);
    return;
  }
  if (!event.type.startsWith('v1.customer.subscription.')) return;
  const subscription = await ask(card, FAILED, () => card.stripe.subscriptions.retrieve(id));
  const customerId =
    typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id;
  const [payer] = await db
    .select({ personId: cards.personId })
    .from(cards)
    .where(eq(cards.customerId, customerId));
  if (payer) return refreshPayment(db, card, payer.personId);
  if (subscription.metadata.app === card.accountUrl && readSubscription(subscription)) {
    card.report({ customerId }, 'カードでの支払いが続いていますが、利用者が見つかりません');
  }
}

function readEvent(card: Card, body: string, signature: string): Stripe.V2.Core.EventNotification {
  try {
    return card.stripe.parseEventNotification(body, signature, card.webhookSecret);
  } catch {
    throw new PaymentError('refused', 'Stripeからの通知であることを確認できません');
  }
}

// ---- 払う ----

/** 会費を申し込む画面を開く。払い終えるまでは、何も変わらない。 */
export async function startPlus(db: Queryable, card: Card, payer: Payer): Promise<PaymentPage> {
  const { plus } = card;
  if (!plus) throw new PaymentError('refused', 'このサーバーでは、Brainoid Plusを利用できません');
  return openCheckout(db, card, payer, async (tx, customer, plusUntil) => {
    // 2つの画面で払って、二重に契約しないように、開いたままの画面を閉じてから、払い終えていないかを確かめる。
    await closeCheckouts(card, customer, 'subscription');
    await refreshPayment(tx, card, payer.personId);
    if ((await findCard(tx, payer.personId))?.state) {
      throw new PaymentError(
        'refused',
        'すでにカードで申し込み済みです。画面を再読み込みしてください',
      );
    }
    const freeUntil =
      plusUntil && plusUntil > new Date()
        ? new Date(Math.max(plusUntil.getTime(), Date.now() + FIRST_PAYMENT_HOURS * 60 * 60_000))
        : null;
    return {
      mode: 'subscription',
      line_items: [
        {
          quantity: 1,
          price_data: {
            product: PLUS_PRODUCT,
            currency: 'jpy',
            unit_amount: plus.yen,
            tax_behavior: 'inclusive',
            recurring: { interval: 'month' },
          },
        },
      ],
      subscription_data: {
        billing_mode: { type: 'flexible' },
        metadata: aboutOf(card, payer),
        ...(freeUntil && { trial_end: Math.ceil(freeUntil.getTime() / 1000) }),
      },
      custom_text: { submit: { message: plusConditions(card, plus, freeUntil) } },
      success_url: returnUrl(card, 'started'),
      cancel_url: `${card.accountUrl}/account#plus`,
    };
  });
}

/** AIの残高を買う画面を開く。1回だけの支払いで、自動では引き落とされない。 */
export const startDeposit = (
  db: Queryable,
  card: Card,
  payer: Payer,
  yen: number,
): Promise<PaymentPage> =>
  openCheckout(db, card, payer, async (tx, customer) => {
    // いくつもの画面を開いて払い、上限を超えないように、前の画面を閉じる。
    await closeCheckouts(card, customer, 'payment');
    const left = await depositsOf(tx, payer.personId);
    if (left.reduce((sum, one) => sum + one.yen, yen) > DEPOSIT_MAX) {
      throw new PaymentError(
        'refused',
        `購入できる残高は、未使用分と合わせて${yenText(DEPOSIT_MAX)}までです`,
      );
    }
    return {
      mode: 'payment',
      line_items: [
        {
          quantity: 1,
          price_data: {
            product: BALANCE_PRODUCT,
            currency: 'jpy',
            unit_amount: yen,
            tax_behavior: 'inclusive',
          },
        },
      ],
      payment_intent_data: {
        metadata: aboutOf(card, payer),
        ...(payer.email && { receipt_email: payer.email }),
      },
      custom_text: { submit: { message: depositConditions(card, yen) } },
      success_url: returnUrl(card, 'deposited'),
      cancel_url: `${card.accountUrl}/account#balance`,
    };
  });

/** 払う画面を作る。利用の停止や退会と重ならないように、この人の行を押さえて作る。 */
async function openCheckout(
  db: Queryable,
  card: Card,
  payer: Payer,
  describe: (
    tx: Queryable,
    customer: string,
    plusUntil: Date | null,
  ) => Promise<Stripe.Checkout.SessionCreateParams>,
): Promise<PaymentPage> {
  return ask(card, FAILED, async () => {
    const customer = await openCustomer(db, card, payer);
    return db.transaction(async (tx) => {
      const { plusUntil } = await holdPayer(tx, payer.personId);
      const { url } = await card.stripe.checkout.sessions.create({
        ...(await describe(tx, customer, plusUntil)),
        customer,
        locale: 'ja',
        allowed_payment_method_types: ['card'],
        wallet_options: { link: { display: 'never' } },
        adaptive_pricing: { enabled: false },
        metadata: aboutOf(card, payer),
        expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_SECONDS,
      });
      if (!url) throw new Error('支払い画面のURLがありません');
      return { url };
    });
  });
}

const aboutOf = ({ accountUrl }: Cashier, { personId }: Payer) => ({ app: accountUrl, personId });

const SECTIONS: Record<PaymentReturn, string> = {
  started: 'plus',
  changed: 'plus',
  deposited: 'balance',
};
const returnUrl = ({ accountUrl }: Cashier, to: PaymentReturn) =>
  `${accountUrl}/account?payment=${to}#${SECTIONS[to]}`;

const yenText = (yen: number) => `${yen.toLocaleString('ja-JP')}円`;
const dayText = (at: Date) =>
  at.toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'long' });

/** 払うボタンの横に出す。特定商取引法が、申し込みの最後の画面に求めるもの。 */
const plusConditions = (
  { disclosureUrl }: Card,
  { yen, benefits }: NonNullable<Card['plus']>,
  freeUntil: Date | null,
) =>
  [
    `${
      freeUntil
        ? `${dayText(freeUntil)}までは無料です。その日に${yenText(yen)}（税込）`
        : `本日${yenText(yen)}（税込）`
    }をお支払いいただき、その後は解約するまで、1か月ごとに同じ金額が自動で引き落とされます。1年間利用した場合の目安は${yenText(yen * 12)}です。`,
    `お申し込み後、すぐに利用できます。${benefits.map((benefit) => `${benefit}。`).join('')}`,
    `Brainoidのアカウントの画面から、いつでも解約できます。解約後も、${freeUntil ? '無料期間と' : ''}支払い済みの期間が終わるまで利用できます。期間の途中で解約しても、返金はありません。`,
    ...disclosure(disclosureUrl),
  ].join('\n\n');

const depositConditions = ({ disclosureUrl }: Card, yen: number) =>
  [
    `AIの残高に${yenText(yen)}を追加します。お支払いは今回限りで、自動で引き落とされることはありません。お支払い後、すぐに利用できます。`,
    '購入した残高に有効期限はありません。退会するときは、未使用分を支払いに使ったカードに返金します。それ以外の返金は、誤って購入し、まだ使っていない場合に限ります。',
    ...disclosure(disclosureUrl),
  ].join('\n\n');

const disclosure = (url: string | null) => (url ? [`[特定商取引法に基づく表記](${url})`] : []);

/** この人の、Stripeでの番号。なければ作る。退会と重なって、Stripeにだけ人が残らないように、行を押さえて作る。 */
async function openCustomer(db: Queryable, card: Card, payer: Payer): Promise<string> {
  const { personId, email } = payer;
  let created: string | null = null;
  try {
    return await db.transaction(async (tx) => {
      await holdPayer(tx, personId);
      const known = await findCard(tx, personId);
      if (known) return known.customerId;
      const { id } = await card.stripe.customers.create({
        ...(email && { email }),
        metadata: aboutOf(card, payer),
      });
      created = id;
      await tx.insert(cards).values({ personId, customerId: id });
      return id;
    });
  } catch (error) {
    // 番号を残せなければ、あとから消せなくなる。作ったばかりのものを、その場で消す。
    if (created) await card.stripe.customers.del(created);
    throw error;
  }
}

/** 開いたままの払う画面を、払えなくする。 */
async function closeCheckouts(
  { stripe }: Cashier,
  customer: string,
  mode?: Stripe.Checkout.Session.Mode,
): Promise<void> {
  for await (const session of stripe.checkout.sessions.list({ customer, status: 'open' })) {
    if (!mode || session.mode === mode) await stripe.checkout.sessions.expire(session.id);
  }
}

// ---- 続ける、やめる ----

/** 解約、カードの変更、領収書の画面を開く。 */
export async function openPayment(
  db: Queryable,
  card: Card,
  personId: string,
  to: 'all' | 'cancel',
): Promise<PaymentPage> {
  const row = await findCard(db, personId);
  if (!row?.subscriptionId) {
    throw new PaymentError(
      'refused',
      'カードでの支払い履歴がありません。画面を再読み込みしてください',
    );
  }
  const { customerId, subscriptionId, state } = row;
  const return_url = returnUrl(card, 'changed');
  const { url } = await ask(card, FAILED, () =>
    card.stripe.billingPortal.sessions.create({
      customer: customerId,
      configuration: card.portal,
      locale: 'ja',
      return_url,
      ...(to === 'cancel' &&
        state && {
          flow_data: {
            type: 'subscription_cancel',
            subscription_cancel: { subscription: subscriptionId },
            after_completion: { type: 'redirect', redirect: { return_url } },
          },
        }),
    }),
  );
  return { url };
}

/**
 * Plusを無料でnか月延ばす。会費を払っている人なら、払った期間のあとに続け、次の支払日も同じだけ延ばす。
 * tooLongなら、重ねられる先の月数を超える。failingなら、引き落とせていない会費がある。どちらも、何も変えない。
 * 支払日を延ばせなければ例外になり、呼んだ側の取引ごと取り消される。
 */
export async function extendPlus(
  tx: Queryable,
  cashier: Cashier | null,
  personId: string,
  months: number,
): Promise<'added' | 'tooLong' | 'failing'> {
  const message =
    '現在、クーポンを利用できません。クーポンは未使用のままなので、しばらく待ってから試してください';
  await holdPerson(tx, personId);
  const known = await findCard(tx, personId);
  if (known && cashier) {
    // 開いたままの申し込みの画面は、いまの期間で作ってある。延びたあとに払うと、無料の間にお金を取ってしまう。
    await ask(cashier, message, () => closeCheckouts(cashier, known.customerId, 'subscription'));
    await refreshPayment(tx, cashier, personId, message);
  }
  const row = await findCard(tx, personId);
  if (row?.state === 'failing') return 'failing';
  if (row?.state && !cashier) throw new PaymentError('unavailable', message);
  if (!(await addPlus(tx, personId, months, row?.state ? row.at : null))) return 'tooLong';
  if (row?.state === 'renewing' && cashier) {
    await refreshPayment(tx, cashier, personId, message);
  }
  return 'added';
}

// ---- ほかの操作で、支払いを終わらせる ----

/** 利用を止めた人から、次のお金を取らないようにする。払った期間は、そのまま終わりまで残る。 */
export async function stopRenewing(
  db: Queryable,
  cashier: Cashier | null,
  personId: string,
): Promise<void> {
  const row = await findCard(db, personId);
  if (!row) return;
  const message =
    '利用は停止しましたが、カードの支払いを停止できませんでした。もう一度操作しても停止できない場合は、Stripeの画面でこの人の契約を解約してください';
  if (!cashier) {
    if (row.state) throw new PaymentError('unavailable', message);
    return;
  }
  await ask(cashier, message, () => closeCheckouts(cashier, row.customerId));
  // 払い終えたばかりで、知らせがまだ届いていない契約も止める。新しい画面は、もう開かない（holdPayer）。
  await refreshPayment(db, cashier, personId, message);
  const { subscriptionId, state } = (await findCard(db, personId)) ?? {};
  if (!subscriptionId) return;
  await ask(cashier, message, async () => {
    if (state === 'renewing') {
      await cashier.stripe.subscriptions.update(subscriptionId, { cancel_at: 'min_period_end' });
    }
    // 払えていない人は、すぐに終える。残すと、Stripeが引き落としを試し続ける。
    if (state === 'failing') await cashier.stripe.subscriptions.cancel(subscriptionId);
  });
  await refreshPayment(db, cashier, personId, message);
}

/**
 * 退会する人の支払いを、すぐに終わらせる。買った残高の残りをカードに返し、Stripeの顧客を、メールアドレスとカードごと消す。
 * 取り消せないので、退会のほかのことが済んでから呼ぶ。払った記録はStripeに残り、請求書には、払ったときのメールアドレスも残る。
 */
export async function endPayment(
  tx: Queryable,
  cashier: Cashier | null,
  personId: string,
): Promise<void> {
  await holdPerson(tx, personId);
  const row = await findCard(tx, personId);
  const message =
    'カードの支払いを停止できなかったため、退会は完了していません。しばらく待ってから、もう一度試してください';
  if (!cashier) {
    if (row?.state || (await depositsOf(tx, personId)).length) {
      throw new PaymentError('unavailable', message);
    }
  } else {
    await ask(cashier, message, async () => {
      if (row) {
        // 払い終えたばかりで、知らせがまだ届いていない分も返す。
        const finish = async () => {
          await closeCheckouts(cashier, row.customerId);
          await receiveDeposits(tx, cashier, personId, message);
        };
        await orGone(finish());
      }
      await returnDeposits(tx, cashier, personId);
      if (row) await orGone(cashier.stripe.customers.del(row.customerId));
    });
  }
  await tx.delete(cards).where(eq(cards.personId, personId));
}

/** Stripeに、もうなければ、そのまま進む。 */
const orGone = (work: Promise<unknown>) =>
  work.catch((error: unknown) => {
    if (!isGone(error)) throw error;
  });

/**
 * 買った残高の残りを、払ったカードに返す。
 * 途中でつながらなくなっても、次に頼まれたときに、もう返した額をStripeに聞いて、残りだけを返す。
 */
async function returnDeposits(tx: Queryable, cashier: Cashier, personId: string): Promise<void> {
  const { stripe, report } = cashier;
  for (const { source } of await depositsOf(tx, personId)) {
    const checkout = source.slice(SOURCE.length);
    const giveUp = () =>
      report(
        { checkout },
        '退会した人に残高を返金できませんでした。Stripeの画面でこの支払いを確認し、返金してください',
      );
    try {
      const session = await stripe.checkout.sessions.retrieve(checkout);
      const { charge, yen } = await readReturned(cashier, idOf(session.payment_intent) ?? '');
      await setReturned(tx, { personId, source }, yen);
      const left = (await depositsOf(tx, personId)).find((one) => one.source === source)?.yen;
      if (!left) continue;
      if (!charge) {
        giveUp();
        continue;
      }
      await stripe.refunds.create({ charge, amount: left, reason: 'requested_by_customer' });
      await setReturned(tx, { personId, source }, yen + left);
    } catch (error) {
      // 断られたものは、待っても返せない。退会は進めて、運営する人に返してもらう。
      if (!isRefused(error)) throw error;
      giveUp();
    }
  }
}
