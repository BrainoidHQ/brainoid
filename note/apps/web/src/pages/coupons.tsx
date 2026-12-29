import {
  COUPON_MONTHS,
  COUPON_NOTE_MAX,
  COUPON_PEOPLE_MAX,
  COUPON_VALID_DAYS,
  type Coupon,
  PLAN_NAMES,
} from '@brainoid/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { Link, Navigate } from 'react-router';
import { api } from '../api.ts';
import { useMe } from '../app.tsx';
import { formatDate, formatDay, formatMonths } from '../parts/format.ts';
import { FreshLink } from '../parts/fresh-link.tsx';
import { Notice } from '../parts/notice.tsx';

const queryKey = ['coupons'];

/** AIプランを無料で使えるクーポンを作り、だれに渡したかを見返す。運営する人だけが開ける。 */
export function CouponsPage() {
  const { isAdmin } = useMe();
  return isAdmin ? <Coupons /> : <Navigate to="/account" replace />;
}

function Coupons() {
  const queries = useQueryClient();
  const coupons = useQuery({ queryKey, queryFn: api.listCoupons });
  const refresh = () => queries.invalidateQueries({ queryKey });
  const create = useMutation({ mutationFn: api.createCoupon, onSuccess: refresh });
  const revoke = useMutation({ mutationFn: api.revokeCoupon, onSuccess: refresh });
  // 取り消したクーポンのリンクを、いつまでも見せておかない。
  const fresh = create.data?.id === revoke.variables ? undefined : create.data;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    create.mutate(
      {
        note: String(fields.get('note')),
        months: COUPON_MONTHS.find((months) => String(months) === fields.get('months')) ?? null,
        people: Number(fields.get('people')),
      },
      { onSuccess: () => form.reset() },
    );
  }

  return (
    <>
      <title>クーポン | Brainoid Note</title>
      <nav className="bar">
        <Link to="/account">アカウント</Link>
      </nav>
      <h1>クーポン</h1>
      <p>
        リンクを受け取った人は、招待がなくても登録でき、自分のプロジェクトを作って、
        {PLAN_NAMES.ai}を無料で使えます。リンクは、作ってから{COUPON_VALID_DAYS}
        日の間に使い始められます。
      </p>
      <form className="fields" onSubmit={submit}>
        <label>
          渡す人のメモ
          <input
            name="note"
            maxLength={COUPON_NOTE_MAX}
            autoComplete="off"
            aria-describedby="note-help"
          />
          <small id="note-help">受け取った人には見えません。</small>
        </label>
        <label>
          無料で使える期間
          <select name="months" defaultValue="3">
            {COUPON_MONTHS.map((months) => (
              <option key={months} value={months}>
                {formatMonths(months)}
              </option>
            ))}
            <option value="">期限なし</option>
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
      {fresh && <FreshLink key={fresh.id} link={`${location.origin}/coupon#${fresh.token}`} />}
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
  const name = coupon.note || `${formatDate(coupon.createdAt)}に作ったクーポン`;
  const state = describeState(coupon);
  return (
    <li>
      <div className="line">
        <span className="body">
          {name}
          <small>
            {coupon.months === null ? '期限なし' : `${formatMonths(coupon.months)}無料`}。
            {coupon.people}人のうち{coupon.useCount}人が使いました。
            {state ?? `${formatDate(coupon.expiresAt)}まで使い始められます。`}
          </small>
          {coupon.usedBy.map(({ userId, displayName, endsAt }) => (
            <small key={userId}>
              {displayName}：{endsAt ? `${formatDay(endsAt)}まで` : '期限なし'}
            </small>
          ))}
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

/** もう使い始められないなら、その理由。 */
function describeState({ isRevoked, useCount, people, expiresAt }: Coupon): string | null {
  if (isRevoked) return '取り消しました。';
  if (useCount >= people) return '使い終わりました。';
  return new Date(expiresAt) <= new Date() ? '期限が過ぎました。' : null;
}
