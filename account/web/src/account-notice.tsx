import type { AccountNotice as Kind } from '@brainoid/account-contract';
import { BALANCE_PATH, PLUS_PATH } from '@brainoid/shared-web/links.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { accountApi, noticeKey } from './api.ts';

const NOTICES: Record<Kind, { message: string; to: string; action: string }> = {
  plusFailing: {
    message:
      'Brainoid Plusの料金をカードから引き落とせませんでした。このままでは無料プランに戻ります。',
    to: PLUS_PATH,
    action: '支払い方法を確認',
  },
  low: {
    message:
      'AIの残高が少なくなったため、AIの自動実行を停止しています。ノートはこのまま書き続けられます。',
    to: BALANCE_PATH,
    action: '残高を見る',
  },
  auto: {
    message:
      'AIの自動実行が今月の上限に達したため、来月まで停止します。自分で使うAIは引き続き利用できます。',
    to: BALANCE_PATH,
    action: '上限を見る',
  },
  plusEnding: {
    message:
      'Brainoid Plusの利用期間がまもなく終了します。終了後は無料プランに戻り、新たに料金がかかることはありません。',
    to: PLUS_PATH,
    action: '終了日を見る',
  },
  plusEnded: {
    message:
      'Brainoid Plusの利用期間が終了し、無料プランに戻りました。保存したファイルはそのまま残っています。古い履歴は、終了から30日後に削除されます。',
    to: PLUS_PATH,
    action: '詳しく見る',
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
