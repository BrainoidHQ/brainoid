import { PAYMENT_RETURNS, type PaymentPage, type PaymentReturn } from '@brainoid/account/contract';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { getPayments } from '@brainoid/shared-web/payments.ts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { accountApi } from './api.ts';

/** カードでの支払い。払う画面も、解約の画面も、Stripeが出す。会費と残高の節が、ここを使う。 */

/** Stripeの画面から戻ったところか。戻ったところなら、払い終えたかをサーバーが確かめるまで、isReadyはfalse。 */
export interface Returned {
  from: PaymentReturn | null;
  isReady: boolean;
  error: unknown;
}

/** Stripeの画面から戻ったときだけ、`?payment=` が付く（account/core の payments.ts）。確かめたら、URLから消す。 */
export function useReturned(): Returned {
  const { search, hash } = useLocation();
  const navigate = useNavigate();
  const [from] = useState(() => {
    const mark = new URLSearchParams(search).get('payment');
    return PAYMENT_RETURNS.find((one) => one === mark) ?? null;
  });
  const check = useQuery({
    queryKey: ['payment', from],
    queryFn: async () => {
      await accountApi.refreshPayments();
      return true;
    },
    enabled: from !== null,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const isReady = from === null || !check.isPending;
  useEffect(() => {
    if (isReady && search) navigate(`/account${hash}`, { replace: true });
  }, [isReady, search, hash, navigate]);
  return { from, isReady, error: check.error };
}

interface PayButtonProps {
  /** 払う画面のURLを受け取る。受け取ったら、そこへ移る。 */
  open: () => Promise<PaymentPage>;
  isPrimary?: boolean;
  children: string;
}

export function PayButton({ open, isPrimary = false, children }: PayButtonProps) {
  const opening = useMutation({
    mutationFn: open,
    onSuccess: ({ url }) => location.assign(url),
  });
  return (
    <>
      <button
        type="button"
        className={isPrimary ? 'primary' : undefined}
        // 移り終えるまでに、2度押せないようにする。
        disabled={opening.isPending || opening.isSuccess}
        onClick={() => opening.mutate()}
      >
        {children}
      </button>
      <Notice error={opening.error} />
    </>
  );
}

/** 払うボタンの下に、いつも添えること。 */
export function PaymentNote() {
  const payments = getPayments();
  if (!payments) return null;
  const { disclosureUrl, isTest } = payments;
  return (
    <>
      {isTest && (
        <p className="notice calm">
          テスト用の決済環境に接続しています。実際のカードは使えず、料金もかかりません。
        </p>
      )}
      <p>
        <small>
          Stripeの画面に移動します。カード番号がBrainoidに送信されることはありません。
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
