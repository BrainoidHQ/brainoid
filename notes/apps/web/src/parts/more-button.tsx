import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import type { UseInfiniteQueryResult } from '@tanstack/react-query';

/** 一覧の続きを読む。読めなかったことも、ここで伝える。 */
export function MoreButton({ list }: { list: UseInfiniteQueryResult<unknown> }) {
  return (
    <>
      <Notice error={list.error} onRetry={() => list.refetch()} />
      {list.hasNextPage && (
        <button
          type="button"
          className="more"
          disabled={list.isFetchingNextPage}
          onClick={() => list.fetchNextPage()}
        >
          続きを表示
        </button>
      )}
    </>
  );
}
