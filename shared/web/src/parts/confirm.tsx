import { type ReactNode, useEffect, useId, useRef } from 'react';
import { Notice } from './notice.tsx';

interface ConfirmProps {
  title: string;
  children: ReactNode;
  /** 実行するボタンの文字。何が起きるかをそのまま書く。 */
  action: string;
  pending: boolean;
  error: unknown;
  onConfirm: () => void;
  onClose: () => void;
}

export function Confirm({
  title,
  children,
  action,
  pending,
  error,
  onConfirm,
  onClose,
}: ConfirmProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => dialog.current?.showModal(), []);

  return (
    <dialog ref={dialog} aria-labelledby={titleId} onClose={onClose}>
      <h2 id={titleId}>{title}</h2>
      <div className="about">{children}</div>
      <Notice error={error} />
      <div className="actions">
        {/* 開いたときの焦点は先頭のボタンに来る。間違えて押しても困らないほうを先に置く。 */}
        <button type="button" onClick={() => dialog.current?.close()}>
          キャンセル
        </button>
        <button type="button" className="danger" disabled={pending} onClick={onConfirm}>
          {action}
        </button>
      </div>
    </dialog>
  );
}
