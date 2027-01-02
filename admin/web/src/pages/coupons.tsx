import {
  COUPON_MEMO_MAX,
  COUPON_PEOPLE_MAX,
  COUPON_VALID_DAYS,
  COUPON_YEN,
  type Coupon,
  GIVEN_MONTHS,
  PLUS_MONTHS,
} from '@brainoid/account/contract';
import { formatDate, formatYen } from '@brainoid/shared-web/parts/format.ts';
import { FreshLink } from '@brainoid/shared-web/parts/fresh-link.tsx';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { getPlus } from '@brainoid/shared-web/plus.ts';
import { accountUrl } from '@brainoid/shared-web/urls.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { Link } from 'react-router';
import { adminApi } from '../api.ts';

const queryKey = ['coupons'];

/** AIの残高や、Plusの無料期間をもらえるクーポンを作り、だれに渡したかを見返す。 */
export function CouponsPage({ usesBalance }: { usesBalance: boolean }) {
  const plus = getPlus();
  const queries = useQueryClient();
  const coupons = useQuery({ queryKey, queryFn: adminApi.listCoupons });
  const refresh = () => queries.invalidateQueries({ queryKey });
  const create = useMutation({ mutationFn: adminApi.createCoupon, onSuccess: refresh });
  const revoke = useMutation({ mutationFn: adminApi.revokeCoupon, onSuccess: refresh });
  // 取り消したクーポンのリンクを、いつまでも見せておかない。
  const fresh = create.data?.id === revoke.variables ? undefined : create.data;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    create.mutate(
      {
        memo: String(fields.get('memo')),
        yen: COUPON_YEN.find((yen) => String(yen) === fields.get('yen')) ?? 0,
        months: PLUS_MONTHS.find((months) => String(months) === fields.get('months')) ?? 0,
        people: Number(fields.get('people')),
      },
      { onSuccess: () => form.reset() },
    );
  }

  return (
    <>
      <title>クーポン | Brainoid Admin</title>
      <nav className="bar">
        <Link to="/">管理画面</Link>
      </nav>
      <h1>クーポン</h1>
      <p>
        受け取った人は、招待がなくても登録して、自分のプロジェクトを作成できます。すでに利用している人も使えます。クーポンの有効期限は、作成から
        {COUPON_VALID_DAYS}日間です。
      </p>
      {usesBalance && <p>受け取ったAIの残高は、{GIVEN_MONTHS}か月間利用できます。</p>}
      {plus && (
        <p>
          Brainoid Plusの期間中は、画像や録音を{plus.gb}
          GBまで保存できます。期間が終わると自動で無料プランに戻り、料金はかかりません。
        </p>
      )}
      <form className="fields" onSubmit={submit}>
        <label>
          渡す相手のメモ
          <input
            name="memo"
            maxLength={COUPON_MEMO_MAX}
            autoComplete="off"
            aria-describedby="memo-help"
          />
          <small id="memo-help">受け取る人には表示されません。</small>
        </label>
        {plus && (
          <label>
            Plusの期間（1人あたり）
            <select name="months" defaultValue={usesBalance ? 0 : PLUS_MONTHS[0]}>
              <option value={0}>なし</option>
              {PLUS_MONTHS.map((months) => (
                <option key={months} value={months}>
                  {months}か月
                </option>
              ))}
            </select>
          </label>
        )}
        {usesBalance && (
          <label>
            残高（1人あたり）
            <select name="yen" defaultValue={1_000}>
              <option value={0}>なし</option>
              {COUPON_YEN.map((yen) => (
                <option key={yen} value={yen}>
                  {formatYen(yen)}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          利用できる人数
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
          クーポンを作成
        </button>
      </form>
      {/* 「#」より後ろはサーバーに送られないので、アクセスログに残らない。 */}
      {fresh && (
        <>
          <FreshLink key={fresh.id} link={accountUrl(`/coupon#${fresh.token}`)} />
          <p>
            コード <code>{fresh.token}</code>{' '}
            だけを伝えて、アカウントの画面の「クーポン」に入力してもらうこともできます。
          </p>
        </>
      )}
      <Notice error={coupons.error} onRetry={() => coupons.refetch()} />
      <Notice error={revoke.error} />
      {coupons.data && coupons.data.length > 0 && (
        <section>
          <h2>作成したクーポン</h2>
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
  const name = coupon.memo || `${formatDate(coupon.createdAt)}に作成したクーポン`;
  const state = describeState(coupon);
  return (
    <li>
      <div className="line">
        <span className="body">
          {name}
          <small>
            {describeGift(coupon)}。{coupon.people}人中{coupon.useCount}人が利用しました。
            {state ?? `${formatDate(coupon.expiresAt)}まで有効です。`}
          </small>
          {coupon.usedBy.length > 0 && (
            <small>
              利用した人：{coupon.usedBy.map(({ displayName }) => displayName).join('、')}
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

const describeGift = ({ yen, months }: Coupon) =>
  [months > 0 && `Plus ${months}か月`, yen > 0 && `残高 ${formatYen(yen)}`]
    .filter(Boolean)
    .join('と、');

/** もう使えないなら、その理由。 */
function describeState({ isRevoked, useCount, people, expiresAt }: Coupon): string | null {
  if (isRevoked) return '取り消し済みです。';
  if (useCount >= people) return 'すべて利用済みです。';
  return new Date(expiresAt) <= new Date() ? '有効期限が切れています。' : null;
}
