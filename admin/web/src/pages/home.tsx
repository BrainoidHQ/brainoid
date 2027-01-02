import { Link } from 'react-router';
import { COUPONS_PATH, PEOPLE_PATH, PUBLICATIONS_PATH } from '../links.ts';

/** 管理画面の入口。製品ごとに分けて並べる。製品が増えたら、ここに足す。 */
export function HomePage({ usesBalance }: { usesBalance: boolean }) {
  return (
    <>
      <title>Brainoid Admin</title>
      <h1>管理画面</h1>
      <section>
        <h2>Brainoid Account</h2>
        <p>
          多く使っている人を確かめて、利用を止められます。
          <Link to={PEOPLE_PATH}>利用者を開く</Link>
        </p>
        {usesBalance && (
          <p>
            AIの残高をもらえるリンクを作って、人に渡せます。
            <Link to={COUPONS_PATH}>クーポンを開く</Link>
          </p>
        )}
      </section>
      <section>
        <h2>Brainoid Notes</h2>
        <p>
          問題のあるノートの一般公開を止められます。
          <Link to={PUBLICATIONS_PATH}>公開ノートを開く</Link>
        </p>
      </section>
    </>
  );
}
