import { formatYen } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { getPlus } from '@brainoid/shared-web/plus.ts';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { adminApi } from '../api.ts';
import { COUPONS_PATH, EMERGENCY_PATH, PEOPLE_PATH, PUBLICATIONS_PATH } from '../links.ts';

/** 管理画面の入口。製品ごとに分けて並べる。製品が増えたら、ここに足す。 */
export function HomePage({ usesBalance }: { usesBalance: boolean }) {
  return (
    <>
      <title>Brainoid Admin</title>
      <h1>管理画面</h1>
      <section>
        <h2>緊急</h2>
        <p>
          問題が起きたときに、機能を個別に停止したり、全員をログアウトさせたりできます。
          <Link to={EMERGENCY_PATH}>緊急ページを開く</Link>
        </p>
      </section>
      <section>
        <h2>Brainoid Account</h2>
        <p>
          利用の多い人を確認し、利用を停止できます。
          <Link to={PEOPLE_PATH}>利用者を開く</Link>
        </p>
        {(usesBalance || getPlus()) && (
          <p>
            AIの残高やBrainoid Plusの無料期間を付与するクーポンを作成できます。
            <Link to={COUPONS_PATH}>クーポンを開く</Link>
          </p>
        )}
        {usesBalance && <Unused />}
      </section>
      <section>
        <h2>Brainoid Notes</h2>
        <p>
          問題のあるノートの一般公開を停止できます。
          <Link to={PUBLICATIONS_PATH}>公開ノートを開く</Link>
        </p>
      </section>
    </>
  );
}

/** 買って、まだ使われていない残高の合計。あとで返すかもしれないお金なので、使わずに取っておく。 */
function Unused() {
  const unused = useQuery({ queryKey: ['unused'], queryFn: adminApi.getUnused });
  return (
    <>
      {unused.data && unused.data.yen > 0 && (
        <p>
          購入されたAIの残高のうち、未使用分は全員で{formatYen(unused.data.yen)}
          です。3月末または9月末に1,000万円を超えている場合は、2か月以内に財務局への届け出が必要です。
        </p>
      )}
      <Notice error={unused.error} onRetry={() => unused.refetch()} />
    </>
  );
}
