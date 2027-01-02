import type { StoredFile } from '@brainoid/drive/contract';
import { Confirm } from '@brainoid/shared-web/parts/confirm.tsx';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { driveApi, filesKey } from './api.ts';

/** 確かめるときに、名前を出すノートの数。 */
const NAMED = 5;

interface MoveButtonProps {
  files: readonly StoredFile[];
  /** ごみ箱に入っているものか。入っていれば、元に戻す。 */
  isTrashed: boolean;
  onMoved?(files: readonly StoredFile[]): void;
}

/**
 * ごみ箱に入れるか、元に戻す。どちらもやり直せるので、すぐに行う。
 * ノートに出ているものだけは、ノートの中でも見えなくなるので、先に確かめる。
 */
export function MoveButton({ files, isTrashed, onMoved }: MoveButtonProps) {
  const queries = useQueryClient();
  const [isAsking, setAsking] = useState(false);
  const move = useMutation({
    mutationFn: () => {
      const ids = files.map(({ id }) => id);
      return isTrashed ? driveApi.restoreFiles(ids) : driveApi.trashFiles(ids);
    },
    onSuccess: async () => {
      setAsking(false);
      onMoved?.(files);
      await queries.invalidateQueries({ queryKey: filesKey });
    },
  });
  const linked = isTrashed ? [] : files.filter(({ links }) => links.length);
  const titles = [...new Set(linked.flatMap(({ links }) => links.map(({ title }) => title)))];
  return (
    <>
      {!isAsking && <Notice error={move.error} />}
      <button
        type="button"
        className={isTrashed ? undefined : 'danger'}
        disabled={!files.length || move.isPending}
        onClick={() => (linked.length ? setAsking(true) : move.mutate())}
      >
        {isTrashed ? '元に戻す' : 'ごみ箱に入れる'}
      </button>
      {isAsking && (
        <Confirm
          title={
            files.length > 1 ? `${files.length}件をごみ箱に入れますか？` : 'ごみ箱に入れますか？'
          }
          action="ごみ箱に入れる"
          pending={move.isPending}
          error={move.error}
          onConfirm={() => move.mutate()}
          onClose={() => {
            setAsking(false);
            move.reset();
          }}
        >
          <p>
            {files.length > 1 && `このうち${linked.length}件は、`}
            ノートで使われています。ごみ箱に入れると、ノートにも表示されなくなります。30日以内であれば元に戻せます。
          </p>
          <ul className="points">
            {titles.slice(0, NAMED).map((title) => (
              <li key={title}>{title}</li>
            ))}
          </ul>
          {titles.length > NAMED && <p>ほか{titles.length - NAMED}件</p>}
        </Confirm>
      )}
    </>
  );
}
