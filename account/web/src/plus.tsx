import type { Plus, PlusPayment } from '@brainoid/account-contract';
import { daysText, type PlusOffer } from '@brainoid/shared-contract';
import { useMe } from '@brainoid/shared-web/members.tsx';
import { formatDate, formatDay, formatYen } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { PlusBenefits } from '@brainoid/shared-web/parts/plus-benefits.tsx';
import { getPayments } from '@brainoid/shared-web/payments.ts';
import { getPlus } from '@brainoid/shared-web/plus.ts';
import { useQuery } from '@tanstack/react-query';
import { accountApi, plusKey } from './api.ts';
import { useArrival } from './arrival.ts';
import { PayButton, PaymentNote, type Returned } from './payments.tsx';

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
        <p role="status">
          {plus.data?.payment && 'お申し込みが完了しました。すぐに利用できます。'}
        </p>
      )}
      {returned.from !== 'deposited' && <Notice error={returned.error} />}
      {plus.data && <Using plus={plus.data} offer={offer} />}
      <Notice error={plus.error} onRetry={() => plus.refetch()} />
    </section>
  );
}

function Using({ plus, offer }: { plus: Plus; offer: PlusOffer }) {
  const { mustAgree } = useMe();
  const { isActive, endsAt, payment, hasReceipts } = plus;
  const canPay = getPayments() !== null;
  return (
    <>
      {isActive ? (
        <p>{endsAt ? `${formatDay(endsAt)}まで利用できます。` : '利用中です。'}</p>
      ) : (
        <p>
          月額{formatYen(offer.yen)}
          （税込）のプランです。利用できる量が次のように増えます。そのほかの機能は、無料プランでもすべて利用できます。
        </p>
      )}
      <PlusBenefits />
      {isActive && endsAt && payment?.state !== 'failing' && (
        <p>
          利用期間が終了すると、自動で無料プランに戻ります。保存したファイルは消えませんが、
          {offer.freeGb}GBを超えている間は新しいファイルを追加できません。
          {daysText(offer.freeHistoryDays)}より前の履歴は、終了から30日後に削除されます。
        </p>
      )}
      {payment && <Paying payment={payment} canPay={canPay} />}
      {!payment &&
        (canPay ? (
          !mustAgree && <Joining offer={offer} freeUntil={endsAt} />
        ) : (
          <p>このサーバーではクーポンで利用できます。カードでの支払いには対応していません。</p>
        ))}
      {!payment && hasReceipts && canPay && (
        <PayButton open={() => accountApi.openPayment('all')}>これまでの領収書</PayButton>
      )}
    </>
  );
}

/** 申し込む前に、いくらを、いつ、どう払い、どうやめるかを、すべて見せる。 */
function Joining({ offer: { yen }, freeUntil }: { offer: PlusOffer; freeUntil: string | null }) {
  const price = `${formatYen(yen)}（税込）`;
  return (
    <>
      <p>
        {freeUntil
          ? '終了後も続けて利用する場合は、今のうちにカードで申し込めます。'
          : 'カードで申し込めます。お支払いと解約については、次のとおりです。'}
      </p>
      <ul className="points">
        <li>
          {freeUntil
            ? `${formatDay(freeUntil)}までは無料です。その日に${price}が引き落とされ、`
            : `申し込んだ日に${price}が引き落とされ、`}
          その後は1か月ごとに同じ金額がカードから引き落とされます。
        </li>
        <li>
          この画面からいつでも解約できます。解約後も、支払い済みの期間が終わるまで利用できます。
        </li>
        <li>期間の途中で解約しても、返金はありません。</li>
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
        <p>解約しました。今後の引き落としはありません。</p>
        {all('解約の取り消し・領収書')}
      </>
    );
  }
  if (state === 'renewing') {
    return (
      <>
        <p>
          次回は{formatDay(at)}に、カードから{formatYen(yen)}
          が引き落とされます。それまで料金はかかりません。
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
        料金の{formatYen(yen)}をカードから引き落とせませんでした。
        {new Date(at) > new Date()
          ? `${formatDate(at)}までに支払いが完了しないと、無料プランに戻ります。`
          : '現在は無料プランに戻っています。支払いが完了すると、再び利用できます。'}
        カードを変更するか、カード会社に確認してください。
      </p>
      <div className="payments">
        {all('カードを変更')}
        {cancel}
      </div>
    </>
  );
}
