import { GIVEN_MONTHS } from '@brainoid/account/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useSession } from '../auth.tsx';
import { SignInButton } from '../pages/sign-in.tsx';
import { formatDay, formatYen } from '../parts/format.ts';
import { Notice } from '../parts/notice.tsx';
import { AgreementNote } from '../parts/terms-links.tsx';
import { accountApi, balanceKey } from './api.ts';

/** もらったクーポンを使う。まだ登録していない人は、ここが登録の入口にもなる。 */
export function CouponPage() {
  const { hash } = useLocation();
  // ログインの小窓を挟んでも失わないよう、最初に読んだ値を持ち続ける。
  const [token] = useState(() => hash.slice(1));
  const { account, signOut } = useSession();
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
        <title>クーポン | Brainoid Notes</title>
        <h1>AIの残高が{formatYen(yen)}増えました</h1>
        <p>
          残高は{formatYen(Math.floor(balanceYen))}です。もらった分は、{GIVEN_MONTHS}
          か月の間、使えます。いくら使ったかは、アカウントの画面で見られます。
        </p>
        <Link className="button primary" to="/">
          Brainoid Notesを開く
        </Link>
      </main>
    );
  }
  if (!token || coupon.error) {
    return (
      <main className="door">
        <title>クーポン | Brainoid Notes</title>
        <h1>クーポンを使えません</h1>
        {coupon.error ? (
          <Notice error={coupon.error} />
        ) : (
          <p>
            リンクの一部が欠けています。送られてきたリンクを、最後までコピーして開いてください。
          </p>
        )}
        <Link to="/">Brainoid Notesを開く</Link>
      </main>
    );
  }
  if (!coupon.data || account === undefined) return null;

  const { yen, expiresAt } = coupon.data;
  return (
    <main className="door">
      <title>クーポン | Brainoid Notes</title>
      <h1>AIの残高{formatYen(yen)}分のクーポン</h1>
      <p>
        Brainoid
        Notesは、書いて、つなげて、AIにも聞けるノートです。カードの登録は要りません。残高を使い切っても、自動で料金がかかることはありません。
      </p>
      <p>{formatDay(expiresAt)}までに使い始めてください。</p>
      {account ? (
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
            {account.name}で使います。
            <button type="button" className="quiet" onClick={signOut}>
              別のアカウントにする
            </button>
          </p>
          <Notice error={apply.error} />
        </>
      ) : (
        <SignInButton />
      )}
    </main>
  );
}
