import type { BalanceNotice as Kind } from '@brainoid/account/contract';
import { BALANCE_PATH } from '@brainoid/shared-web/links.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { accountApi, noticeKey } from './api.ts';

const MESSAGES: Record<Kind, string> = {
  low: 'AIの残高が少なくなりました。自動で動くAIは休んでいます。ノートは、このまま書き続けられます。',
  auto: '自動で動くAIが、今月の上限に達したので、来月まで休みます。自分で頼むAIは、このまま使えます。',
};

/** 残高が少ないことなどを、どの画面でも上に1度だけ出す。閉じるか、残高を見に行けば、もう出さない。 */
export function BalanceNotice() {
  const queries = useQueryClient();
  const { data } = useQuery({
    queryKey: noticeKey,
    queryFn: accountApi.getNotice,
    staleTime: 60_000,
  });
  const dismiss = useMutation({
    mutationFn: accountApi.dismissNotice,
    onMutate: () => queries.setQueryData(noticeKey, { notice: null }),
  });
  if (!data?.notice) return null;
  return (
    <aside className="notice calm" aria-label="AIの残高">
      <span>{MESSAGES[data.notice]}</span>
      <Link to={BALANCE_PATH} onClick={() => dismiss.mutate()}>
        {data.notice === 'auto' ? '上限を見る' : '残高を見る'}
      </Link>
      <button type="button" onClick={() => dismiss.mutate()}>
        閉じる
      </button>
    </aside>
  );
}
