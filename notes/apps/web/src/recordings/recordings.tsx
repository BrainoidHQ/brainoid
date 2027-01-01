import { isMakingMinutes, type Member, type Recording } from '@brainoid/contract';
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
            {!hasAudio && <small>音声は消しました</small>}
          </p>
          <State recording={recording} sending={sending} />
        </div>
        {Boolean(sending?.error) && (
          <button type="button" onClick={sending?.retry}>
            もう一度送る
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
              選び直す
            </button>
          )}
        {isMakingMinutes(recording) && (
          <button type="button" disabled={stop.isPending} onClick={() => stop.mutate()}>
            やめる
          </button>
        )}
        {canRetry && (
          <button type="button" disabled={retry.isPending} onClick={() => retry.mutate()}>
            もう一度作る
          </button>
        )}
        {hasTranscript && (
          <button type="button" onClick={() => setOpen('transcript')}>
            元の会話
          </button>
        )}
        {mayErase && (
          <Menu label="録音の操作">
            {hasAudio && hasTranscript && (
              <button type="button" className="danger" onClick={() => setOpen('audio')}>
                音声だけを消す
              </button>
            )}
            <button type="button" className="danger" onClick={() => setOpen('all')}>
              {hasTranscript ? '録音と元の会話を消す' : '録音を消す'}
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
          title={open === 'audio' ? '音声だけを消しますか？' : '録音を消しますか？'}
          action="消す"
          pending={erase.isPending}
          error={erase.error}
          onConfirm={() => erase.mutate(open)}
          onClose={close}
        >
          {open === 'audio'
            ? '元の会話の文字は残ります。音声はすぐに消え、元に戻せません。'
            : `${hasTranscript ? '音声と、元の会話の文字' : '音声'}がすぐに消え、元に戻せません。ノートに書いた議事録は、そのまま残ります。`}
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
        if (sending?.error) return '送れませんでした。';
        if (sending) {
          return `送っています… ${Math.floor(sending.progress * 100)}%。送り終わるまで、この画面を閉じないでください。`;
        }
        return recording.mayErase
          ? '送っている途中で止まったようです。'
          : `${recording.by ?? 'ほかの人'}が送っている途中です。`;
      case 'waiting':
        return '順番を待っています。画面を閉じても、議事録はできあがります。';
      case 'transcribing':
        return '文字にしています。画面を閉じても、議事録はできあがります。';
      case 'writing':
        return '議事録を書いています。画面を閉じても、できあがります。';
      case 'stopped':
        return '途中でやめました。';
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
      return 'このファイルから、音声を読み取れませんでした。別の形で保存して、入れ直してください。';
    case 'silent':
      return '話している声が見つかりませんでした。別の録音か、確かめてください。';
    case 'longer':
      return '録音が、はじめに読み取った長さより長いものでした。もう一度作ると、正しい長さで始めます。';
    case 'busy':
      return 'AIが混み合っていて、作れませんでした。少し待って、もう一度試してください。';
    case 'too_long':
      return '時間がかかりすぎて、作れませんでした。録音を分けると、作れることがあります。';
    case 'refused':
      return 'AIが、この会議の議事録を書くのを断りました。';
    default:
      return '議事録を作れませんでした。少し待って、もう一度試してください。';
  }
}
