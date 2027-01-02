import type { AccountNotice as Kind } from '@brainoid/account/contract';
import { BALANCE_PATH, PLUS_PATH } from '@brainoid/shared-web/links.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { accountApi, noticeKey } from './api.ts';

const NOTICES: Record<Kind, { message: string; to: string; action: string }> = {
  plusFailing: {
    message:
      'Brainoid Plusの会費を、カードから引き落とせませんでした。このままだと、無料に戻ります。',
    to: PLUS_PATH,
    action: '支払いを直す',
  },
  low: {
    message:
      'AIの残高が少なくなりました。自動で動くAIは休んでいます。ノートは、このまま書き続けられます。',
    to: BALANCE_PATH,
    action: '残高を見る',
  },
  auto: {
    message:
      '自動で動くAIが、今月の上限に達したので、来月まで休みます。自分で頼むAIは、このまま使えます。',
    to: BALANCE_PATH,
    action: '上限を見る',
  },
  plusEnding: {
    message:
      'Brainoid Plusが、もうすぐ終わります。終わると無料に戻り、新しく料金がかかることはありません。',
    to: PLUS_PATH,
    action: '終わる日を見る',
  },
  plusEnded: {
    message: 'Brainoid Plusが終わり、無料に戻りました。入れたファイルは、そのまま残っています。',
    to: PLUS_PATH,
    action: 'くわしく見る',
  },
};

/** 残高が少ないことや、Plusが終わること、会費を払えなかったことを、どの画面でも上に1度だけ出す。閉じるか、見に行けば、もう出さない。 */
export function AccountNotice() {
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
  const { notice } = data;
  const { message, to, action } = NOTICES[notice];
  return (
    <aside className="notice calm" aria-label="アカウントからのお知らせ">
      <span>{message}</span>
      <Link to={to} onClick={() => dismiss.mutate(notice)}>
        {action}
      </Link>
      <button type="button" onClick={() => dismiss.mutate(notice)}>
        閉じる
      </button>
    </aside>
  );
}
