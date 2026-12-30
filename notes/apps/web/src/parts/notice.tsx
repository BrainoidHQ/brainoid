import { FirebaseError } from 'firebase/app';
import { Link } from 'react-router';
import { ApiError } from '../api.ts';
import { describeSignInError } from '../auth.tsx';
import { getCardPlan } from '../card-plan.ts';
import { PLAN_PATH } from '../links.ts';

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
      {error instanceof ApiError && error.code === 'ai_limit' && getCardPlan() && (
        <Link to={PLAN_PATH}>プランを見る</Link>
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
  if (error instanceof ApiError) return error.message;
  if (error instanceof FirebaseError) return describeSignInError(error);
  return '問題が起きました。ページを読み込み直してください';
}
