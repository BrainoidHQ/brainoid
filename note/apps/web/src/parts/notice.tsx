import { FirebaseError } from 'firebase/app';
import { ApiError } from '../api.ts';
import { describeSignInError } from '../auth.tsx';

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
  if (error instanceof ApiError) return error.message;
  if (error instanceof FirebaseError) return describeSignInError(error);
  return '問題が起きました。ページを読み込み直してください';
}
