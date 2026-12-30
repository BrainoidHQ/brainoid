import { type AccountPlan, type CardPayment, type CardPlan, PLAN_NAMES } from '@brainoid/contract';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { api } from '../api.ts';
import { useMe } from '../app.tsx';
import { getCardPlan } from '../card-plan.ts';
import { PLAN_PATH } from '../links.ts';
import { formatDate, formatDay, formatYen } from '../parts/format.ts';
import { Notice } from '../parts/notice.tsx';

/** いまのプランと、AIの残り。カードでの申し込みと解約も、ここから始める。 */
export function PlanSection() {
  const { hash, search } = useLocation();
  const navigate = useNavigate();
  const section = useRef<HTMLElement>(null);
  // Stripeの画面から戻ったときだけ、`?payment=` が付く（apps/apiのplans/payments.ts）。
  const [returned] = useState(() => new URLSearchParams(search).get('payment'));
  const plan = useQuery({
    queryKey: ['account', 'plan'],
    queryFn: returned ? api.refreshPayment : api.getAccountPlan,
    staleTime: 0,
  });
  const isReady = plan.isSuccess;
  useEffect(() => {
    if (isReady && search) navigate(PLAN_PATH, { replace: true });
  }, [isReady, search, navigate]);
  useEffect(() => {
    if (hash === '#plan') section.current?.scrollIntoView();
  }, [hash]);

  return (
    <section ref={section} className="plan">
      <h2>プラン</h2>
      {returned === 'started' && (
        <p role="status">
          {plan.data?.payment && `申し込みが済みました。${PLAN_NAMES.ai}を使えます。`}
        </p>
      )}
      {plan.data && (
        <>
          <p>
            {PLAN_NAMES[plan.data.plan]}
            {plan.data.endsAt &&
              `（${formatDay(plan.data.endsAt)}まで。そのあとは${PLAN_NAMES.free}に戻り、書いたものはそのまま残ります）`}
          </p>
          <p>
            使えるAIの残りは{Math.round((1 - plan.data.used) * 100)}%です。
            {plan.data.resetsAt && `${formatDate(plan.data.resetsAt)}に100%へ戻ります。`}
            なくなっても、ノートは書き続けられます。
          </p>
          <Card plan={plan.data} />
        </>
      )}
      <Notice error={plan.error} onRetry={() => plan.refetch()} />
    </section>
  );
}

function Card({ plan }: { plan: AccountPlan }) {
  const { mustAgree } = useMe();
  const offer = getCardPlan();
  if (!offer) return null;
  const { payment, hasReceipts } = plan;
  if (payment) return <Paying payment={payment} />;
  return (
    <>
      {plan.plan === 'free' && !mustAgree && <Offer offer={offer} />}
      {plan.plan === 'ai' && plan.endsAt && (
        <p>
          期間が終わったあとは、カードで月{formatYen(offer.yen)}（税込）を払うと、続けられます。
        </p>
      )}
      {hasReceipts && <OpenButton to="all">これまでの領収書</OpenButton>}
    </>
  );
}

/** 申し込む前に、いくらを、いつ、どう払い、どうやめるかを、すべて見せる。 */
function Offer({ offer: { yen, times, disclosureUrl, isTest } }: { offer: CardPlan }) {
  const start = useMutation({ mutationFn: api.startPayment, onSuccess: leaveFor });
  return (
    <>
      <h3>{PLAN_NAMES.ai}にする</h3>
      <p>
        月{formatYen(yen)}（税込）で、毎月使えるAIの量が、
        {times ? `${PLAN_NAMES.free}の${times}倍に増えます。` : '増えます。'}
        ノートの機能は、どちらのプランも同じです。
      </p>
      <ul className="points">
        <li>申し込んだ日に払い、そのあとは1か月ごとに、同じ金額がカードから引き落とされます。</li>
        <li>AIの残りは、引き落としの日ごとに100%へ戻ります。</li>
        <li>いつでも、この画面から解約できます。解約しても、払った月の終わりまで使えます。</li>
        <li>途中で解約した分の返金はありません。</li>
      </ul>
      {isTest && (
        <p className="notice calm">
          テスト用の支払いにつながっています。本物のカードでは払えず、お金もかかりません。
        </p>
      )}
      <Notice error={start.error} />
      <button
        type="button"
        className="primary"
        disabled={start.isPending}
        onClick={() => start.mutate()}
      >
        カードで申し込む
      </button>
      <p>
        <small>
          Stripeの画面に移ります。カードの番号は、Brainoid Notesには渡りません。
          {disclosureUrl && (
            <a href={disclosureUrl} target="_blank" rel="noreferrer">
              特定商取引法に基づく表記
            </a>
          )}
        </small>
      </p>
    </>
  );
}

function Paying({ payment: { state, yen, at } }: { payment: CardPayment }) {
  if (state === 'canceling') {
    return (
      <>
        <p>カードの支払いは、解約しました。これからは引き落とされません。</p>
        <OpenButton to="all">解約の取り消し・領収書</OpenButton>
      </>
    );
  }
  if (state === 'renewing') {
    return (
      <>
        <p>
          次は{formatDate(at)}に、カードから{formatYen(yen)}を引き落とします。
        </p>
        <div className="pair">
          <OpenButton to="all">カードの変更・領収書</OpenButton>
          <OpenButton to="cancel">解約する</OpenButton>
        </div>
      </>
    );
  }
  return (
    <>
      <p className="notice" role="alert">
        カードから{formatYen(yen)}を引き落とせませんでした。
        {new Date(at) > new Date()
          ? `${formatDate(at)}までに払えないと、${PLAN_NAMES.free}に戻ります。それまでは、前の1か月のAIの残りを使えます。`
          : `いまは${PLAN_NAMES.free}です。払えると、${PLAN_NAMES.ai}に戻ります。`}
        カードを変えるか、カード会社に確かめてください。
      </p>
      <div className="pair">
        <OpenButton to="all">カードを変える</OpenButton>
        <OpenButton to="cancel">解約する</OpenButton>
      </div>
    </>
  );
}

/** 支払いの管理は、Stripeの画面でしてもらう。 */
function OpenButton({ to, children }: { to: 'all' | 'cancel'; children: string }) {
  const open = useMutation({ mutationFn: () => api.openPayment(to), onSuccess: leaveFor });
  return (
    <>
      <button type="button" disabled={open.isPending} onClick={() => open.mutate()}>
        {children}
      </button>
      <Notice error={open.error} />
    </>
  );
}

const leaveFor = ({ url }: { url: string }) => location.assign(url);
