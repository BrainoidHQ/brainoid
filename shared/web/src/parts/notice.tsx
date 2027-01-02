import { Link } from 'react-router';
import { usesBalance } from '../ai.ts';
import { ApiError, Explained } from '../api.ts';
import { BALANCE_PATH } from '../links.ts';
import { driveUrl } from '../urls.ts';

interface NoticeProps {
  error: unknown;
  onRetry?: () => void;
}

/** うまくいかなかったことを、その場で伝える。 */
export function Notice({ error, onRetry }: NoticeProps) {
  const message = describe(error);
  if (!message) return null;
  return (
    <p className="notice" role="alert">
      {message}
      {error instanceof ApiError && error.code === 'ai_limit' && (
        <Link to={BALANCE_PATH}>{usesBalance() ? '残高を見る' : '残りの利用枠を見る'}</Link>
      )}
      {error instanceof ApiError && error.code === 'storage_full' && (
        <a href={driveUrl()}>Driveで空き容量を増やす</a>
      )}
      {onRetry && (
        <button type="button" onClick={onRetry}>
          もう一度試す
        </button>
      )}
    </p>
  );
}

function describe(error: unknown): string | null {
  if (!error) return null;
  if (error instanceof Explained) return error.message || null;
  return '問題が発生しました。ページを再読み込みしてください';
}
