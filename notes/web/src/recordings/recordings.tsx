import { isMakingMinutes, type Member, type Recording } from '@brainoid/notes-contract';
import { Confirm } from '@brainoid/shared-web/parts/confirm.tsx';
import { formatLength, formatTime } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { api } from '../api.ts';
import { Menu } from '../parts/menu.tsx';
import { recordingsKey, stopSending, useSending } from './files.ts';
import { Questions } from './questions.tsx';
import { TranscriptDialog } from './transcript.tsx';

/** 知らせが届かなかったときのために、作っている間は、ときどき自分でも見に行く。 */
const CHECK_MS = 10_000;

interface RecordingsProps {
  slug: string;
  noteId: string;
  members: readonly Member[];
  /** 送るのが途中で止まったので、もう一度ファイルを選ぶ。AIを止めていて、議事録を作れなければundefined。 */
  onChooseAgain: (() => void) | undefined;
}

/** ノートに入れた録音。本文の上に、1つずつ並べる。なければ、何も出さない。 */
export function Recordings({ slug, noteId, members, onChooseAgain }: RecordingsProps) {
  const list = useQuery({
    queryKey: recordingsKey(slug, noteId),
    queryFn: () => api.listRecordings(slug, noteId),
    staleTime: 0,
    refetchInterval: ({ state }) => (state.data?.some(isMakingMinutes) ? CHECK_MS : false),
  });
  if (!list.data?.length) return null;
  return (
    <section className="recordings" aria-label="録音">
      {list.data.map((recording) => (
        <Strip
          key={recording.id}
          slug={slug}
          noteId={noteId}
          recording={recording}
          members={members}
          onChooseAgain={onChooseAgain}
        />
      ))}
    </section>
  );
}

interface StripProps extends RecordingsProps {
  recording: Recording;
}

function Strip({ slug, noteId, recording, members, onChooseAgain }: StripProps) {
  const { id, step, hasAudio, hasTranscript, mayErase } = recording;
  const queries = useQueryClient();
  const sending = useSending(id);
  const [open, setOpen] = useState<'transcript' | 'audio' | 'all' | null>(null);
  const close = () => setOpen(null);
  const refresh = () => queries.invalidateQueries({ queryKey: recordingsKey(slug, noteId) });
  const retry = useMutation({
    mutationFn: () => api.requestMinutes(slug, noteId, id),
    onSettled: refresh,
  });
  const stop = useMutation({
    mutationFn: () => api.stopMinutes(slug, noteId, id),
    onSettled: refresh,
  });
  const erase = useMutation({
    mutationFn: (only: 'audio' | 'all') => api.eraseRecording(slug, noteId, id, only),
    onSuccess: async () => {
      stopSending(id);
      await refresh();
      close();
    },
  });
  const chooseAgain = useMutation({
    mutationFn: () => api.eraseRecording(slug, noteId, id, 'all'),
    onSuccess: async () => {
      stopSending(id);
      await refresh();
      onChooseAgain?.();
    },
  });
  const isFailed = step === 'failed' || step === 'stopped';
  // ファイルのほうに理由があれば、同じものを頼み直しても、同じ結果になる。
  const canRetry =
    onChooseAgain && isFailed && !['unreadable', 'silent'].includes(recording.problem ?? '');
  return (
    <div className="recording">
      <div className="recording-line">
        <div>
          <p className="recording-name">
            {formatTime(recording.startedAt)}の録音（{formatLength(recording.seconds)}）
            {!hasAudio && <small>音声は削除済み</small>}
          </p>
          <State recording={recording} sending={sending} />
        </div>
        {Boolean(sending?.error) && (
          <button type="button" onClick={sending?.retry}>
            再送信
          </button>
        )}
        {step === 'uploading' &&
          (!sending || sending.error !== null) &&
          mayErase &&
          onChooseAgain && (
            <button
              type="button"
              disabled={chooseAgain.isPending}
              onClick={() => chooseAgain.mutate()}
            >
              選択し直す
            </button>
          )}
        {isMakingMinutes(recording) && (
          <button type="button" disabled={stop.isPending} onClick={() => stop.mutate()}>
            キャンセル
          </button>
        )}
        {canRetry && (
          <button type="button" disabled={retry.isPending} onClick={() => retry.mutate()}>
            もう一度作成
          </button>
        )}
        {hasTranscript && (
          <button type="button" onClick={() => setOpen('transcript')}>
            文字起こし
          </button>
        )}
        {mayErase && (
          <Menu label="録音の操作">
            {hasAudio && hasTranscript && (
              <button type="button" className="danger" onClick={() => setOpen('audio')}>
                音声だけを削除
              </button>
            )}
            <button type="button" className="danger" onClick={() => setOpen('all')}>
              {hasTranscript ? '録音と文字起こしを削除' : '録音を削除'}
            </button>
          </Menu>
        )}
      </div>
      <Notice
        error={sending?.error ?? retry.error ?? stop.error ?? (open ? null : chooseAgain.error)}
      />
      {step === 'done' && (
        <Questions slug={slug} noteId={noteId} recording={recording} members={members} />
      )}
      {open === 'transcript' && (
        <TranscriptDialog
          slug={slug}
          noteId={noteId}
          recording={recording}
          members={members}
          onClose={close}
        />
      )}
      {(open === 'audio' || open === 'all') && (
        <Confirm
          title={open === 'audio' ? '音声だけを削除しますか？' : '録音を削除しますか？'}
          action="削除"
          pending={erase.isPending}
          error={erase.error}
          onConfirm={() => erase.mutate(open)}
          onClose={close}
        >
          {open === 'audio'
            ? '文字起こしは残ります。音声はすぐに削除され、元に戻せません。'
            : `${hasTranscript ? '音声と文字起こし' : '音声'}はすぐに削除され、元に戻せません。ノートに追記された議事録はそのまま残ります。`}
        </Confirm>
      )}
    </div>
  );
}

interface StateProps {
  recording: Recording;
  sending: ReturnType<typeof useSending>;
}

/** いま何をしているか。終わっていれば、何も出さない。 */
function State({ recording, sending }: StateProps) {
  const describe = (): ReactNode => {
    switch (recording.step) {
      case 'uploading':
        if (sending?.error) return '送信できませんでした。';
        if (sending) {
          return `送信しています… ${Math.floor(sending.progress * 100)}%。完了するまで、この画面を閉じないでください。`;
        }
        return recording.mayErase
          ? '送信が途中で止まりました。'
          : `${recording.by ?? 'ほかの人'}が送信しています。`;
      case 'waiting':
        return '順番を待っています。画面を閉じても、議事録は作成されます。';
      case 'transcribing':
        return '文字起こしをしています。画面を閉じても、議事録は作成されます。';
      case 'writing':
        return '議事録を作成しています。画面を閉じても、作成は続きます。';
      case 'stopped':
        return 'キャンセルしました。';
      case 'failed':
        return describeProblem(recording.problem);
      case 'done':
        return null;
    }
  };
  const text = describe();
  return text && <p role="status">{text}</p>;
}

function describeProblem(problem: Recording['problem']): string {
  switch (problem) {
    case 'unreadable':
      return 'このファイルから音声を読み取れませんでした。別の形式で保存して、追加し直してください。';
    case 'silent':
      return '話し声を検出できませんでした。正しい録音ファイルか確認してください。';
    case 'longer':
      return '録音が、最初に読み取った長さよりも長いことがわかりました。もう一度作成すると、正しい長さで処理します。';
    case 'busy':
      return 'AIが混み合っているため、作成できませんでした。しばらく待ってから、もう一度試してください。';
    case 'too_long':
      return '時間がかかりすぎたため、作成できませんでした。録音を分けると、作成できることがあります。';
    case 'refused':
      return 'AIはこの会議の議事録を作成できませんでした。';
    default:
      return '議事録を作成できませんでした。しばらく待ってから、もう一度試してください。';
  }
}
