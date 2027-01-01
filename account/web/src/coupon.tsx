import { GIVEN_MONTHS } from '@brainoid/account/contract';
import { describePerson, SignOutButton, usePerson } from '@brainoid/shared-web/login.tsx';
import { formatDay, formatYen } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { AgreementNote } from '@brainoid/shared-web/parts/terms-links.tsx';
import { notesUrl } from '@brainoid/shared-web/urls.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useLocation } from 'react-router';
import { accountApi, balanceKey } from './api.ts';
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
      await queries.invalidateQueries({ queryKey: balanceKey });
    },
  });
  const coupon = useQuery({
    queryKey: ['coupon', token],
    queryFn: () => accountApi.previewCoupon(token),
    // 使ったあとに確かめ直すと、「もう使われています」と出てしまう。
    enabled: token !== '' && !apply.isSuccess,
  });

  if (apply.data) {
    const { yen, balanceYen } = apply.data;
    return (
      <main className="door">
        <title>クーポン | Brainoid Account</title>
        <h1>AIの残高が{formatYen(yen)}増えました</h1>
        <p>
          残高は{formatYen(Math.floor(balanceYen))}です。もらった分は、{GIVEN_MONTHS}
          か月の間、使えます。いくら使ったかは、アカウントの画面で見られます。
        </p>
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
        <a href={notesUrl()}>Brainoid Notesを開く</a>
      </main>
    );
  }
  if (!coupon.data) return null;

  const { yen, expiresAt } = coupon.data;
  return (
    <main className="door">
      <title>クーポン | Brainoid Account</title>
      <h1>AIの残高{formatYen(yen)}分のクーポン</h1>
      <p>
        Brainoid
        Notesは、書いて、つなげて、AIにも聞けるノートです。カードの登録は要りません。残高を使い切っても、自動で料金がかかることはありません。
      </p>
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
