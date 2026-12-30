import { PLAN_NAMES } from '@brainoid/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import { api } from '../api.ts';
import { useSession } from '../auth.tsx';
import { formatDay, formatMonths } from '../parts/format.ts';
import { Notice } from '../parts/notice.tsx';
import { AgreementNote } from '../parts/terms-links.tsx';
import { SignInButton } from './sign-in.tsx';

/** もらったクーポンを使う。まだ登録していない人は、ここが登録の入口にもなる。 */
export function CouponPage() {
  const { hash } = useLocation();
  // ログインの小窓を挟んでも失わないよう、最初に読んだ値を持ち続ける。
  const [token] = useState(() => hash.slice(1));
  const { account, signOut } = useSession();
  const queries = useQueryClient();

  const apply = useMutation({
    mutationFn: () => api.applyCoupon(token),
    onSuccess: () => queries.invalidateQueries({ queryKey: ['session'] }),
  });
  const coupon = useQuery({
    queryKey: ['coupon', token],
    queryFn: () => api.previewCoupon(token),
    // 使ったあとに確かめ直すと、「もう使われています」と出てしまう。
    enabled: token !== '' && !apply.isSuccess,
  });

  if (apply.data) {
    const { endsAt } = apply.data;
    return (
      <main className="door">
        <title>クーポン | Brainoid Notes</title>
        <h1>{PLAN_NAMES.ai}を使えるようになりました</h1>
        <p>
          {endsAt
            ? `${formatDay(endsAt)}まで、無料で使えます。そのあとは${PLAN_NAMES.free}に戻り、書いたものはそのまま残ります。`
            : '期限はありません。ずっと無料で使えます。'}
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

  const { months, expiresAt } = coupon.data;
  return (
    <main className="door">
      <title>クーポン | Brainoid Notes</title>
      <h1>
        {months === null
          ? `${PLAN_NAMES.ai}をずっと無料で使えるクーポン`
          : `${PLAN_NAMES.ai}を${formatMonths(months)}無料で使えるクーポン`}
      </h1>
      <p>
        Brainoid
        Notesは、書いて、つなげて、AIにも聞けるノートです。カードの登録は要りません。期限が来ても、自動で料金がかかることはありません。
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
            {account.email}で使います。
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
