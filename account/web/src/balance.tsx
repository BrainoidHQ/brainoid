import {
  type AiAccount,
  type AiAllowance,
  type AiBalance,
  AUTO_LIMIT_MAX,
  AUTO_RESERVE_YEN,
  DEPOSIT_MAX,
  DEPOSIT_YEN,
  type UseLine,
} from '@brainoid/account-contract';
import { useMe } from '@brainoid/shared-web/members.tsx';
import { formatDate, formatDay, formatTime, formatYen } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { getPayments } from '@brainoid/shared-web/payments.ts';
import { notesUrl } from '@brainoid/shared-web/urls.ts';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { accountApi, balanceKey, noticeKey } from './api.ts';
import { useArrival } from './arrival.ts';
import { PayButton, PaymentNote, type Returned } from './payments.tsx';

/** AIの残高と、今月の使いみち。自動で動くAIの上限も、ここで決める。 */
export function BalanceSection({ returned }: { returned: Returned }) {
  const balance = useQuery({
    queryKey: balanceKey,
    queryFn: accountApi.getBalance,
    staleTime: 0,
    enabled: returned.isReady,
  });
  const section = useArrival('#balance', balance.isSuccess);

  return (
    <section ref={section} className="balance">
      <h2>{balance.data?.kind === 'allowance' ? 'AI' : 'AIの残高'}</h2>
      {returned.from === 'deposited' && (
        <>
          <p role="status">{balance.data && !returned.error && 'AIの残高を追加しました。'}</p>
          <Notice error={returned.error} />
        </>
      )}
      {balance.data &&
        (balance.data.kind === 'balance' ? (
          <Balance balance={balance.data} />
        ) : (
          <Allowance allowance={balance.data} />
        ))}
      <Notice error={balance.error} onRetry={() => balance.refetch()} />
    </section>
  );
}

/** 残高を使わないサーバーで、今月使える残り。 */
const Allowance = ({ allowance: { used, resetsAt } }: { allowance: AiAllowance }) => (
  <p>
    今月のAI利用枠の残りは{Math.round((1 - used) * 100)}%です。{formatDate(resetsAt)}
    に100%に戻ります。使い切っても、ノートは書き続けられます。
  </p>
);

const KIND_NAMES = { trial: 'お試し分', gift: '受け取った分' };

function Balance({ balance }: { balance: AiBalance }) {
  const { yen, given, bought, month } = balance;
  const [isOpen, setIsOpen] = useState(false);
  const spent = month.reduce((total, row) => total + row.yen, 0);
  // 1円未満の端数で、持っているより多く見せない。
  const amount = formatYen(Math.floor(yen));
  return (
    <>
      <p className="amount">{amount}</p>
      {(given.length > 0 || bought > 0) && (
        <ul className="points">
          {given.map((credit) => (
            <li key={`${credit.kind} ${credit.expiresAt}`}>
              {KIND_NAMES[credit.kind]} {formatYen(credit.yen)}
              {credit.expiresAt && `（${formatDay(credit.expiresAt)}まで）`}
            </li>
          ))}
          {bought > 0 && <li>購入した分 {formatYen(bought)}（期限なし）</li>}
        </ul>
      )}
      <p>
        AIを使った分だけ残高から差し引きます。
        {getPayments() === null && '残高はクーポンで追加できます。'}
        残高がなくなっても、ノートは書き続けられます。
      </p>
      {getPayments() && <Deposit bought={bought} />}

      <h3>今月の利用内訳{spent > 0 && ` ${formatYen(spent)}`}</h3>
      {month.length > 0 ? (
        <ul className="lines">
          {month.map((row) => (
            <li key={`${row.product} ${row.use} ${row.isAuto}`}>
              <div className="line">
                <span className="body">{nameOfUse(row)}</span>
                <span className="meta">{formatYen(row.yen)}</span>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p>今月はまだ利用していません。</p>
      )}

      <AutoLimit balance={balance} />

      <h3>利用履歴</h3>
      {isOpen ? (
        <Uses />
      ) : (
        <button type="button" onClick={() => setIsOpen(true)}>
          履歴を見る
        </button>
      )}
    </>
  );
}

// ---- 残高を買う ----

function Deposit({ bought }: { bought: number }) {
  const { mustAgree } = useMe();
  if (mustAgree) return null;
  const choices = DEPOSIT_YEN.filter((yen) => Math.floor(bought) + yen <= DEPOSIT_MAX);
  return (
    <>
      <h3>残高を購入する</h3>
      <ul className="points">
        <li>支払いは1回限りで、自動で引き落とされることはありません。</li>
        <li>
          購入した残高に有効期限はありません。退会するときは、未使用分を支払いに使ったカードに返金します。
        </li>
        <li>購入できるのは、未使用分と合わせて{formatYen(DEPOSIT_MAX)}までです。</li>
      </ul>
      {choices.length > 0 && (
        <>
          <div className="payments">
            {choices.map((yen) => (
              <PayButton key={yen} open={() => accountApi.startDeposit(yen)}>
                {`${formatYen(yen)}分を購入`}
              </PayButton>
            ))}
          </div>
          <PaymentNote />
        </>
      )}
    </>
  );
}

// ---- 使いみち ----

/** 製品ごとの、使いみちの名前。知らない製品の分は「AI」とだけ書く。 */
const USE_NAMES: Record<string, string> = {
  'notes ask': '@AI への質問',
  'notes chat': 'チャット',
  'notes rewrite': '文章の書き直し',
  'notes mention': 'エージェントへの依頼',
  'notes agent': 'エージェントの自動実行',
  'notes check': 'エージェントの指示の確認',
  'notes minutes': '録音からの議事録作成',
  'notes tidy': 'ノートの自動整理',
};
const nameOfUse = ({ product, use }: { product: string; use: string }) =>
  USE_NAMES[`${product} ${use}`] ?? 'AI';

/** 残高から引いた1回ずつ。自動で動いた分は何十回にもなるので、1日ごとにまとめる。 */
function Uses() {
  const uses = useInfiniteQuery({
    queryKey: [...balanceKey, 'uses'],
    queryFn: ({ pageParam }) => accountApi.listUses(pageParam),
    initialPageParam: '',
    getNextPageParam: ({ next }) => next,
    staleTime: 0,
  });
  const lines = uses.data?.pages.flatMap((page) => page.lines) ?? [];
  return (
    <>
      {uses.isSuccess && lines.length === 0 && <p>まだ履歴がありません。</p>}
      <ul className="lines">
        {gather(lines).map((line) => (
          <li key={line.id}>
            <div className="line">
              <span className="body">
                {nameOfUse(line)}
                {line.times > 1 && ` ${line.times}回`}
                <small>
                  {line.isAuto ? formatDate(line.at) : formatTime(line.at)}
                  {line.place && (
                    <>
                      {'　'}
                      <a href={notesUrl(line.place.path)}>{line.place.title}</a>
                    </>
                  )}
                </small>
              </span>
              <span className="meta">{formatYen(line.yen)}</span>
            </div>
          </li>
        ))}
      </ul>
      <Notice error={uses.error} onRetry={() => uses.refetch()} />
      {uses.hasNextPage && (
        <button
          type="button"
          className="quiet"
          disabled={uses.isFetchingNextPage}
          onClick={() => uses.fetchNextPage()}
        >
          以前の履歴も見る
        </button>
      )}
    </>
  );
}

interface Gathered extends UseLine {
  times: number;
}

function gather(lines: readonly UseLine[]): Gathered[] {
  const gathered: Gathered[] = [];
  const days = new Map<string, Gathered>();
  for (const line of lines) {
    const key = `${formatDay(line.at)} ${line.product} ${line.use}`;
    const same = line.isAuto ? days.get(key) : undefined;
    if (same) {
      same.times += 1;
      same.yen += line.yen;
      if (same.place?.path !== line.place?.path) same.place = null;
      continue;
    }
    const first = { ...line, times: 1 };
    gathered.push(first);
    if (line.isAuto) days.set(key, first);
  }
  return gathered;
}

// ---- 自動で動くAI ----

/** 上限を変える。ほかの画面に出ている残高も、知らせも、一緒に新しくする。 */
export function useAutoLimit() {
  const queries = useQueryClient();
  return useMutation({
    mutationFn: accountApi.setAutoLimit,
    onSuccess: (account: AiAccount) => {
      queries.setQueryData(balanceKey, account);
      return queries.invalidateQueries({ queryKey: noticeKey });
    },
  });
}

function AutoLimit({ balance: { yen, auto } }: { balance: AiBalance }) {
  const [isChanging, setIsChanging] = useState(false);
  const change = useAutoLimit();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const limit = Number(new FormData(event.currentTarget).get('limit'));
    change.mutate(limit, { onSuccess: () => setIsChanging(false) });
  }

  return (
    <>
      <h3>AIの自動実行</h3>
      <p>
        {auto.limitYen === 0
          ? '上限が0円のため、自動実行は行われません。'
          : `月${formatYen(auto.limitYen)}まで利用します。今月の利用額は${formatYen(auto.usedYen)}です。${
              auto.usedYen >= auto.limitYen
                ? '上限に達したため、来月まで停止しています。'
                : '上限に達すると、来月まで停止します。'
            }`}
        {yen < AUTO_RESERVE_YEN &&
          `残高が${formatYen(AUTO_RESERVE_YEN)}を下回ったため、現在は停止しています。残りの残高は、自分でAIを使うときに利用できます。`}
      </p>
      {isChanging ? (
        <form className="fields" onSubmit={submit}>
          <label>
            1か月の上限（円）
            <input
              name="limit"
              type="number"
              inputMode="numeric"
              min={0}
              max={AUTO_LIMIT_MAX}
              step={1}
              defaultValue={auto.limitYen}
              required
              aria-describedby="limit-help"
            />
            <small id="limit-help">0円にすると、自動実行は行われなくなります。</small>
          </label>
          <Notice error={change.error} />
          <div className="pair">
            <button type="submit" disabled={change.isPending}>
              上限を保存
            </button>
            <button type="button" className="quiet" onClick={() => setIsChanging(false)}>
              キャンセル
            </button>
          </div>
        </form>
      ) : (
        <button type="button" onClick={() => setIsChanging(true)}>
          上限を変更
        </button>
      )}
      <p role="status">{change.isSuccess && !isChanging && '上限を変更しました'}</p>
    </>
  );
}
