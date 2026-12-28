import { ApiError } from '../api.ts';

interface NoticeProps {
  error: unknown;
  onRetry?: () => void;
}

/** うまくいかなかったことを、その場で伝える。 */
export function Notice({ error, onRetry }: NoticeProps) {
  if (!error) return null;
  const message =
    error instanceof ApiError ? error.message : '問題が起きました。ページを読み込み直してください';
  return (
    <p className="notice" role="alert">
      {message}
      {onRetry && (
        <button type="button" onClick={onRetry}>
          もう一度試す
        </button>
      )}
    </p>
  );
}
