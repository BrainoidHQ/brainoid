import type { StorageUse } from '@brainoid/drive-contract';
import { PLUS_PATH } from '@brainoid/shared-web/links.ts';
import { Confirm } from '@brainoid/shared-web/parts/confirm.tsx';
import { formatMegabytes } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { getPlus } from '@brainoid/shared-web/plus.ts';
import { accountUrl } from '@brainoid/shared-web/urls.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { driveApi, filesKey } from './api.ts';

/** 1人の容量の枠と、ごみ箱を空にするところ。 */

export const useStorageUse = () =>
  useQuery({ queryKey: [...filesKey, 'use'], queryFn: driveApi.getStorageUse, staleTime: 0 });

export const isNearlyFull = ({ used, limit }: StorageUse) => used > limit * 0.9;

/** どれだけ使っているか。 */
export function StorageBar() {
  const use = useStorageUse();
  if (!use.data) return <Notice error={use.error} onRetry={() => use.refetch()} />;
  const { used, trashed, limit } = use.data;
  const plus = getPlus();
  return (
    <div className="storage">
      <meter min={0} max={limit} value={used} high={limit * 0.9} aria-label="使用容量" />
      <p>
        {formatBytes(limit)}中{formatBytes(used)}を使用中
        {trashed > 0 && `（ごみ箱の${formatBytes(trashed)}を含む）`}
      </p>
      {isNearlyFull(use.data) && (
        <p>
          容量がいっぱいになると、新しい画像や録音を追加できなくなります。保存済みのファイルは引き続き閲覧できます。
        </p>
      )}
      {plus && limit < plus.gb * GB && (
        <a href={accountUrl(PLUS_PATH)}>Brainoid Plusなら{plus.gb}GBまで</a>
      )}
    </div>
  );
}

const GB = 1024 ** 3;
const gigabytes = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 1 });
export const formatBytes = (bytes: number) =>
  bytes >= GB ? `${gigabytes.format(bytes / GB)}GB` : formatMegabytes(bytes);

/** 自分が入れたものだけを、完全に消す。 */
export function EmptyTrash() {
  const queries = useQueryClient();
  const trashed = useStorageUse().data?.trashed ?? 0;
  const [isAsking, setAsking] = useState(false);
  const empty = useMutation({
    mutationFn: driveApi.emptyTrash,
    onSuccess: async () => {
      setAsking(false);
      await queries.invalidateQueries({ queryKey: filesKey });
    },
  });
  if (!trashed) return null;
  return (
    <>
      <button type="button" className="danger" onClick={() => setAsking(true)}>
        ごみ箱を空にする
      </button>
      {isAsking && (
        <Confirm
          title="ごみ箱を空にしますか？"
          action="完全に削除"
          pending={empty.isPending}
          error={empty.error}
          onConfirm={() => empty.mutate()}
          onClose={() => {
            setAsking(false);
            empty.reset();
          }}
        >
          <p>
            {formatBytes(trashed)}
            の空き容量が増えます。削除した画像は元に戻せません。ほかの人が追加したファイルは残ります。
          </p>
        </Confirm>
      )}
    </>
  );
}
