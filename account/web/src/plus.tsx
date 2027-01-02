import type { Plus, PlusPayment } from '@brainoid/account/contract';
import type { PublicConfig } from '@brainoid/shared-contract';
import { useMe } from '@brainoid/shared-web/members.tsx';
import { formatDate, formatDay, formatYen } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { getPayments } from '@brainoid/shared-web/payments.ts';
import { getPlus } from '@brainoid/shared-web/plus.ts';
import { useQuery } from '@tanstack/react-query';
import { accountApi, plusKey } from './api.ts';
import { useArrival } from './arrival.ts';
import { PayButton, PaymentNote, type Returned } from './payments.tsx';

type Offer = NonNullable<PublicConfig['plus']>;

/** 会費のBrainoid Plus。いつまで使えるか、終わるとどうなるか。申し込みも解約も、ここから始める。 */
export function PlusSection({ returned }: { returned: Returned }) {
  const offer = getPlus();
  const plus = useQuery({
    queryKey: plusKey,
    queryFn: accountApi.getPlus,
    staleTime: 0,
    enabled: returned.isReady,
  });
  const section = useArrival('#plus', plus.isSuccess);
  if (!offer) return null;
  return (
    <section ref={section}>
      <h2>Brainoid Plus</h2>
      {returned.from === 'started' && (
        <p role="status">{plus.data?.payment && '申し込みが済みました。もう使えます。'}</p>
      )}
      {returned.from !== 'deposited' && <Notice error={returned.error} />}
      {plus.data && <Using plus={plus.data} offer={offer} />}
      <Notice error={plus.error} onRetry={() => plus.refetch()} />
    </section>
  );
}

function Using({ plus, offer }: { plus: Plus; offer: Offer }) {
  const { mustAgree } = useMe();
  const { isActive, endsAt, payment, hasReceipts } = plus;
  const canPay = getPayments() !== null;
  return (
    <>
      {isActive ? (
        <p>
          {endsAt ? `${formatDay(endsAt)}まで使えます。` : '使っています。'}
          画像や録音を、合わせて{offer.gb}GBまで入れられます。
        </p>
      ) : (
        <p>
          画像や録音を入れられる大きさが、{offer.freeGb}GBから{offer.gb}GBになる、月
          {formatYen(offer.yen)}（税込）の会費です。ほかの機能は、会費がなくても、すべて使えます。
        </p>
      )}
      {isActive && endsAt && payment?.state !== 'failing' && (
        <p>
          終わると、自動で無料に戻ります。入れたファイルは消えませんが、{offer.freeGb}
          GBを超えている間は、新しく入れられません。
        </p>
      )}
      {payment && <Paying payment={payment} canPay={canPay} />}
      {!payment &&
        (canPay ? (
          !mustAgree && <Joining offer={offer} freeUntil={endsAt} />
        ) : (
          <p>このサーバーでは、クーポンで使えます。カードでは払えません。</p>
        ))}
      {!payment && hasReceipts && canPay && (
        <PayButton open={() => accountApi.openPayment('all')}>これまでの領収書</PayButton>
      )}
    </>
  );
}

/** 申し込む前に、いくらを、いつ、どう払い、どうやめるかを、すべて見せる。 */
function Joining({ offer: { yen }, freeUntil }: { offer: Offer; freeUntil: string | null }) {
  const price = `${formatYen(yen)}（税込）`;
  return (
    <>
      {freeUntil && <p>終わったあとも使うなら、いまのうちに、カードで申し込めます。</p>}
      <ul className="points">
        <li>
          {freeUntil
            ? `${formatDay(freeUntil)}までは無料のままです。その日に${price}を払い、`
            : `申し込んだ日に${price}を払い、`}
          そのあとは1か月ごとに、同じ金額がカードから引き落とされます。
        </li>
        <li>いつでも、この画面から解約できます。解約しても、払った月の終わりまで使えます。</li>
        <li>途中で解約した分の返金はありません。</li>
      </ul>
      <PayButton isPrimary open={accountApi.startPlus}>
        カードで申し込む
      </PayButton>
      <PaymentNote />
    </>
  );
}

function Paying({ payment, canPay }: { payment: PlusPayment; canPay: boolean }) {
  const { state, yen, at } = payment;
  // 支払いの設定を外したサーバーでも、払っていることは見せる。
  const all = (label: string) =>
    canPay && <PayButton open={() => accountApi.openPayment('all')}>{label}</PayButton>;
  const cancel = canPay && (
    <PayButton open={() => accountApi.openPayment('cancel')}>解約する</PayButton>
  );
  if (state === 'canceling') {
    return (
      <>
        <p>会費は、解約しました。これからは引き落とされません。</p>
        {all('解約の取り消し・領収書')}
      </>
    );
  }
  if (state === 'renewing') {
    return (
      <>
        <p>
          次は{formatDay(at)}に、カードから{formatYen(yen)}
          を引き落とします。それまでは、お金はかかりません。
        </p>
        <div className="payments">
          {all('カードの変更・領収書')}
          {cancel}
        </div>
      </>
    );
  }
  return (
    <>
      <p className="notice" role="alert">
        会費の{formatYen(yen)}を、カードから引き落とせませんでした。
        {new Date(at) > new Date()
          ? `${formatDate(at)}までに払えないと、無料に戻ります。`
          : 'いまは、無料に戻っています。払えると、また使えます。'}
        カードを変えるか、カード会社に確かめてください。
      </p>
      <div className="payments">
        {all('カードを変える')}
        {cancel}
      </div>
    </>
  );
}
