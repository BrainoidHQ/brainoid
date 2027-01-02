import { GIVEN_MONTHS } from '@brainoid/account/contract';
import { describePerson, SignOutButton, usePerson } from '@brainoid/shared-web/login.tsx';
import { formatDay, formatYen } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { AgreementNote } from '@brainoid/shared-web/parts/terms-links.tsx';
import { getPlus } from '@brainoid/shared-web/plus.ts';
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
      months > 0 && `Brainoid Plusが${months}か月`,
      yen > 0 && `AIの残高が${formatYen(yen)}`,
    ];
    return (
      <main className="door">
        <title>クーポン | Brainoid Account</title>
        <h1>{added.filter(Boolean).join('、')}増えました</h1>
        {months > 0 && (
          <p>
            {plus.endsAt && `Brainoid Plusは、${formatDay(plus.endsAt)}まで使えます。`}
            {plus.payment?.state === 'renewing' &&
              `会費の次の引き落としは、${formatDay(plus.payment.at)}になりました。それまでは、お金はかかりません。`}
            画像や録音を、{getPlus()?.gb}GBまで入れられます。
          </p>
        )}
        {yen > 0 && (
          <p>
            残高は{formatYen(Math.floor(balanceYen))}です。もらった分は、{GIVEN_MONTHS}
            か月の間、使えます。いくら使ったかは、アカウントの画面で見られます。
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
        <h1>クーポンを使えません</h1>
        {coupon.error ? (
          <Notice error={coupon.error} />
        ) : (
          <p>
            リンクの一部が欠けています。送られてきたリンクを、最後までコピーして開いてください。
          </p>
        )}
        {person ? (
          <Link to="/account">アカウントの画面で、コードを入れ直す</Link>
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
      <h1>{given.filter(Boolean).join('と、')}のクーポン</h1>
      <p>
        Brainoid
        Notesは、書いて、つなげて、AIにも聞けるノートです。カードの登録は要りません。もらった分を使い終わっても、新しく料金がかかることはありません。
      </p>
      {months > 0 && (
        <p>
          Brainoid Plusの間は、画像や録音を{getPlus()?.gb}
          GBまで入れられます。もう使っていれば、いまの終わりから{months}
          か月延びます。会費を払っていれば、次の引き落としが、同じだけ先になります。
        </p>
      )}
      <p>{formatDay(expiresAt)}までに使い始めてください。</p>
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
            {describePerson(person)}で使います。
            <SignOutButton className="quiet">別のアカウントにする</SignOutButton>
          </p>
          <Notice error={apply.error} />
        </>
      ) : (
        <SignInButtons />
      )}
    </main>
  );
}
