import { UnusableImage } from '@brainoid/drive-web/shrink.ts';
import { ApiError } from '@brainoid/shared-web/api.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { type Problem, useProblems } from './images.ts';

/** 入れられなかった画像の知らせ。長いノートでも見えるように、画面の下に留める。 */
export function ImageProblems() {
  const problems = useProblems();
  const [first, ...others] = problems;
  if (!first) return null;
  // 何枚も続けて断られたら、同じ理由のものは、まとめて知らせる。
  const reason = reasonOf(first);
  const same = [first, ...others.filter((one) => reasonOf(one) === reason)];
  const name = `「${first.name}」${same.length > 1 ? `など${same.length}枚` : ''}`;
  const isStorageFull = first.error instanceof ApiError && first.error.code === 'storage_full';
  const canRetry = first.retry !== null;
  return (
    <div className="reply-bar" role="alert">
      <span>
        {name}を{canRetry ? '送信できませんでした' : '追加できませんでした'}。
        {!isStorageFull && reason}
      </span>
      {isStorageFull && <Notice error={first.error} />}
      {canRetry && (
        <button
          type="button"
          onClick={() => {
            for (const { retry } of same) retry?.();
          }}
        >
          再送信
        </button>
      )}
      <button
        type="button"
        className="quiet"
        onClick={() => {
          for (const { close } of same) close();
        }}
      >
        {canRetry ? 'キャンセル' : '閉じる'}
      </button>
    </div>
  );
}

const reasonOf = ({ error, retry }: Problem): string =>
  error instanceof ApiError || error instanceof UnusableImage
    ? error.message
    : retry
      ? 'もう一度試してください'
      : '';
