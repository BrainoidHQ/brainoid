import { PLAN_NAMES } from '@brainoid/contract';
import { Link, Navigate, Outlet } from 'react-router';
import { useMe } from '../../app.tsx';
import { COUPONS_PATH, PEOPLE_PATH, PUBLICATIONS_PATH } from '../../links.ts';

/**
 * 運営する人だけを通す。ほかの人には、ない場所を開いたときと同じに見せる。
 * 守っているのはAPIで、ここは使えない画面を見せないだけ。
 */
export function Admins() {
  const me = useMe();
  return me.isAdmin ? <Outlet context={me} /> : <Navigate to="/" replace />;
}

/** 管理画面の入口。ほかの画面からはつながないので、URLを直接開く。 */
export function AdminPage() {
  return (
    <>
      <title>管理画面 | Brainoid Notes</title>
      <h1>管理画面</h1>
      <section>
        <h2>利用者</h2>
        <p>
          多く使っている人を確かめて、利用を止められます。
          <Link to={PEOPLE_PATH}>利用者を開く</Link>
        </p>
      </section>
      <section>
        <h2>クーポン</h2>
        <p>
          {PLAN_NAMES.ai}を無料で使えるリンクを作って、人に渡せます。
          <Link to={COUPONS_PATH}>クーポンを開く</Link>
        </p>
      </section>
      <section>
        <h2>公開ページ</h2>
        <p>
          問題のあるページの一般公開を止められます。
          <Link to={PUBLICATIONS_PATH}>公開ページを開く</Link>
        </p>
      </section>
    </>
  );
}
