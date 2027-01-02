import { GIVEN_MONTHS } from '@brainoid/account-contract';
import { describePerson, SignOutButton, usePerson } from '@brainoid/shared-web/login.tsx';
import { formatDay, formatYen } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { PlusBenefits } from '@brainoid/shared-web/parts/plus-benefits.tsx';
import { AgreementNote } from '@brainoid/shared-web/parts/terms-links.tsx';
import { notesUrl } from '@brainoid/shared-web/urls.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import { accountApi } from './api.ts';
import { SignInButtons } from './sign-in-buttons.tsx';

/** もらったクーポンを使う。まだ登録していない人は、ここが登録の入口にもなる。 */
export function CouponPage() {
  const { hash } = useLocation();
  const [token] = useState(() => hash.slice(1));
  const person = usePerson();
  const queries = useQueryClient();

  const apply = useMutation({
    mutationFn: () => accountApi.applyCoupon(token),
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: ['session'] });
      await queries.invalidateQueries({ queryKey: ['account'] });
    },
  });
  const coupon = useQuery({
    queryKey: ['coupon', token],
    queryFn: () => accountApi.previewCoupon(token),
    // 使ったあとに確かめ直すと、「もう使われています」と出てしまう。
    enabled: token !== '' && !apply.isSuccess,
  });

  if (apply.data) {
    const { yen, months, balanceYen, plus } = apply.data;
    const added = [
      months > 0 && `Brainoid Plusが${months}か月分`,
      yen > 0 && `AIの残高が${formatYen(yen)}分`,
    ];
    return (
      <main className="door">
        <title>クーポン | Brainoid Account</title>
        <h1>{added.filter(Boolean).join('、')}追加されました</h1>
        {months > 0 && (
          <>
            <p>
              {plus.endsAt && `Brainoid Plusは${formatDay(plus.endsAt)}まで利用できます。`}
              {plus.payment?.state === 'renewing' &&
                `次回の引き落とし日は${formatDay(plus.payment.at)}になりました。それまで料金はかかりません。`}
            </p>
            <PlusBenefits />
          </>
        )}
        {yen > 0 && (
          <p>
            残高は{formatYen(Math.floor(balanceYen))}です。クーポンで受け取った残高の有効期限は
            {GIVEN_MONTHS}か月です。利用額はアカウントの画面で確認できます。
          </p>
        )}
        <a className="button primary" href={notesUrl()}>
          Brainoid Notesを開く
        </a>
      </main>
    );
  }
  if (!token || coupon.error) {
    return (
      <main className="door">
        <title>クーポン | Brainoid Account</title>
        <h1>クーポンを利用できません</h1>
        {coupon.error ? (
          <Notice error={coupon.error} />
        ) : (
          <p>リンクの一部が欠けています。受け取ったリンク全体をコピーして開いてください。</p>
        )}
        {person ? (
          <Link to="/account">アカウントの画面でコードを入力し直す</Link>
        ) : (
          <a href={notesUrl()}>Brainoid Notesを開く</a>
        )}
      </main>
    );
  }
  if (!coupon.data) return null;

  const { yen, months, expiresAt } = coupon.data;
  const given = [
    months > 0 && `Brainoid Plus ${months}か月分`,
    yen > 0 && `AIの残高${formatYen(yen)}分`,
  ];
  return (
    <main className="door">
      <title>クーポン | Brainoid Account</title>
      <h1>{given.filter(Boolean).join('と')}のクーポン</h1>
      <p>
        Brainoid
        Notesは、書いて、つなげて、AIにも聞けるノートです。カードの登録は不要です。クーポンの分を使い切っても、料金が発生することはありません。
      </p>
      {months > 0 && (
        <>
          <p>Brainoid Plusの期間中は、利用できる量が次のように増えます。</p>
          <PlusBenefits />
          <p>
            すでに利用中の場合は、利用期間が{months}
            か月延長されます。カードで支払っている場合は、次回の引き落とし日も同じ期間だけ先に延びます。
          </p>
        </>
      )}
      <p>有効期限は{formatDay(expiresAt)}です。</p>
      {person ? (
        <>
          <button
            type="button"
            className="primary"
            disabled={apply.isPending}
            onClick={() => apply.mutate()}
          >
            クーポンを使う
          </button>
          <AgreementNote action="クーポンを使う" />
          <p className="aside">
            {describePerson(person)}で利用します。
            <SignOutButton className="quiet">別のアカウントを使う</SignOutButton>
          </p>
          <Notice error={apply.error} />
        </>
      ) : (
        <SignInButtons />
      )}
    </main>
  );
}
