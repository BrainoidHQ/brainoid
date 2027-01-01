import {
  COUPON_MEMO_MAX,
  COUPON_PEOPLE_MAX,
  COUPON_VALID_DAYS,
  COUPON_YEN,
  type Coupon,
  GIVEN_MONTHS,
} from '@brainoid/account/contract';
import { accountApi } from '@brainoid/account-web/api.ts';
import { formatDate, formatYen } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { accountUrl } from '@brainoid/shared-web/urls.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { Link } from 'react-router';
import { ADMIN_PATH } from '../../links.ts';
import { FreshLink } from '../../parts/fresh-link.tsx';

const queryKey = ['coupons'];

/** AIの残高をもらえるクーポンを作り、だれに渡したかを見返す。 */
export function CouponsPage() {
  const queries = useQueryClient();
  const coupons = useQuery({ queryKey, queryFn: accountApi.listCoupons });
  const refresh = () => queries.invalidateQueries({ queryKey });
  const create = useMutation({ mutationFn: accountApi.createCoupon, onSuccess: refresh });
  const revoke = useMutation({ mutationFn: accountApi.revokeCoupon, onSuccess: refresh });
  // 取り消したクーポンのリンクを、いつまでも見せておかない。
  const fresh = create.data?.id === revoke.variables ? undefined : create.data;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    create.mutate(
      {
        memo: String(fields.get('memo')),
        yen: COUPON_YEN.find((yen) => String(yen) === fields.get('yen')) ?? COUPON_YEN[0],
        people: Number(fields.get('people')),
      },
      { onSuccess: () => form.reset() },
    );
  }

  return (
    <>
      <title>クーポン | Brainoid Notes</title>
      <nav className="bar">
        <Link to={ADMIN_PATH}>管理画面</Link>
      </nav>
      <h1>クーポン</h1>
      <p>
        リンクを受け取った人は、招待がなくても登録でき、自分のプロジェクトを作って、
        もらった残高でAIを使えます。リンクは、作ってから{COUPON_VALID_DAYS}
        日の間、残高は、もらってから
        {GIVEN_MONTHS}か月の間、使えます。
      </p>
      <form className="fields" onSubmit={submit}>
        <label>
          渡す人のメモ
          <input
            name="memo"
            maxLength={COUPON_MEMO_MAX}
            autoComplete="off"
            aria-describedby="memo-help"
          />
          <small id="memo-help">受け取った人には見えません。</small>
        </label>
        <label>
          渡す残高（1人分）
          <select name="yen" defaultValue={1_000}>
            {COUPON_YEN.map((yen) => (
              <option key={yen} value={yen}>
                {formatYen(yen)}
              </option>
            ))}
          </select>
        </label>
        <label>
          使える人数
          <input
            name="people"
            type="number"
            min={1}
            max={COUPON_PEOPLE_MAX}
            defaultValue={1}
            required
          />
        </label>
        <Notice error={create.error} />
        <button type="submit" disabled={create.isPending}>
          クーポンを作る
        </button>
      </form>
      {/* 「#」より後ろはサーバーに送られないので、アクセスログに残らない。 */}
      {fresh && <FreshLink key={fresh.id} link={accountUrl(`/coupon#${fresh.token}`)} />}
      <Notice error={coupons.error} onRetry={() => coupons.refetch()} />
      <Notice error={revoke.error} />
      {coupons.data && coupons.data.length > 0 && (
        <section>
          <h2>作ったクーポン</h2>
          <ul className="lines">
            {coupons.data.map((coupon) => (
              <CouponLine
                key={coupon.id}
                coupon={coupon}
                isPending={revoke.isPending}
                onRevoke={() => revoke.mutate(coupon.id)}
              />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

interface CouponLineProps {
  coupon: Coupon;
  isPending: boolean;
  onRevoke(): void;
}

function CouponLine({ coupon, isPending, onRevoke }: CouponLineProps) {
  const name = coupon.memo || `${formatDate(coupon.createdAt)}に作ったクーポン`;
  const state = describeState(coupon);
  return (
    <li>
      <div className="line">
        <span className="body">
          {name}
          <small>
            {formatYen(coupon.yen)}。{coupon.people}人のうち{coupon.useCount}人が使いました。
            {state ?? `${formatDate(coupon.expiresAt)}まで使えます。`}
          </small>
          {coupon.usedBy.length > 0 && (
            <small>
              使った人：{coupon.usedBy.map(({ displayName }) => displayName).join('、')}
            </small>
          )}
        </span>
        {!state && (
          <button
            type="button"
            className="quiet"
            aria-label={`${name}を取り消す`}
            disabled={isPending}
            onClick={onRevoke}
          >
            取り消す
          </button>
        )}
      </div>
    </li>
  );
}

/** もう使えないなら、その理由。 */
function describeState({ isRevoked, useCount, people, expiresAt }: Coupon): string | null {
  if (isRevoked) return '取り消しました。';
  if (useCount >= people) return '使い終わりました。';
  return new Date(expiresAt) <= new Date() ? '期限が過ぎました。' : null;
}
