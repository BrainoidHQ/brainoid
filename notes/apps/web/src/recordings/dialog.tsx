import { FILE_BYTES_MAX, type NoteSummary, RECORDING_SECONDS_MAX } from '@brainoid/contract';
import { usesBalance } from '@brainoid/shared-web/ai.ts';
import { BALANCE_PATH } from '@brainoid/shared-web/links.ts';
import { formatLength, formatMegabytes } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api.ts';
import { ACCEPTED, readSeconds, recordingsKey, sendRecording, typeOf } from './files.ts';

interface RecordingDialogProps {
  slug: string;
  /** 議事録を書くノート。まだなければ、ここで作る。 */
  findNote(startedAt: Date): Promise<NoteSummary>;
  /** 送り始めた。 */
  onStarted(note: NoteSummary): void;
  onClose(): void;
}

interface Chosen {
  file: File;
  type: string | null;
  /** 読めなければnull。本人に聞く。 */
  seconds: number | null;
}

/** 録音のファイルを選んで、議事録を頼む。送っている間も、ノートに戻って書ける。 */
export function RecordingDialog({ slug, findNote, onStarted, onClose }: RecordingDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const queries = useQueryClient();
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [minutes, setMinutes] = useState('');
  const [startedAt, setStartedAt] = useState('');
  useEffect(() => dialog.current?.showModal(), []);
  const allowance = useQuery({
    queryKey: ['projects', slug, 'recording-allowance'],
    queryFn: () => api.getRecordingAllowance(slug),
    staleTime: 0,
  });

  const choose = useMutation({
    mutationFn: async (file: File) => ({
      file,
      type: typeOf(file),
      seconds: await readSeconds(file),
    }),
    onSuccess: (read) => {
      setChosen(read);
      // ファイルの日時は、録り終えたときのもの。長さの分だけ戻すと、始まった時刻になる。
      const at = new Date(read.file.lastModified - (read.seconds ?? 0) * 1000);
      setStartedAt(toField(at));
    },
  });
  const seconds = chosen?.seconds ?? Number(minutes) * 60;
  const send = useMutation({
    mutationFn: async ({ file, type }: Chosen) => {
      const at = new Date(startedAt);
      const note = await findNote(at);
      const key = recordingsKey(slug, note.id);
      const refresh = () => void queries.invalidateQueries({ queryKey: key });
      const input = { type: type ?? '', seconds, startedAt: at };
      await sendRecording({ slug, noteId: note.id }, file, input, refresh);
      refresh();
      return note;
    },
    onSuccess: (note) => {
      dialog.current?.close();
      onStarted(note);
    },
  });

  const left = allowance.data?.seconds;
  const problem = chosen && problemOf(chosen, seconds, left);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (chosen && !problem) send.mutate(chosen);
  }
  return (
    <dialog ref={dialog} className="recording-dialog" aria-labelledby={titleId} onClose={onClose}>
      <h2 id={titleId}>録音から議事録を作る</h2>
      <form onSubmit={submit}>
        <div className="about">
          <p>
            会議の録音を文字にして、決まったことと、やることを、ノートに書き足します。ボイスメモや、会議アプリの録画のファイルを使えます。
          </p>
        </div>
        <label className="file-field">
          録音のファイル
          <input
            type="file"
            accept={ACCEPTED}
            required
            disabled={send.isPending}
            onChange={({ currentTarget: { files } }) => {
              setChosen(null);
              send.reset();
              const file = files?.[0];
              if (file) choose.mutate(file);
            }}
          />
        </label>
        {choose.isPending && <p role="status">長さを調べています…</p>}
        {chosen && (
          <>
            {chosen.seconds === null ? (
              <label>
                録音の長さ（分）
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={RECORDING_SECONDS_MAX / 60}
                  required
                  value={minutes}
                  onChange={(event) => setMinutes(event.currentTarget.value)}
                />
                <small>
                  このブラウザーでは、長さを読めませんでした。だいたいでよいので、長めに書いてください。
                </small>
              </label>
            ) : (
              <p>長さは{formatLength(chosen.seconds)}です。</p>
            )}
            <label>
              会議が始まった日時
              <input
                type="datetime-local"
                required
                value={startedAt}
                onChange={(event) => setStartedAt(event.currentTarget.value)}
              />
              <small>「来週の水曜」などを、この日から数えて日付にします。</small>
            </label>
          </>
        )}
        {left !== undefined && (
          <p className="remaining">
            {left < 60
              ? '使えるAIの残りが、ありません。'
              : `いまの残りで、あと約${formatLength(roundDown(left))}の録音から作れます。`}
            {problem === SHORT && (
              <Link to={BALANCE_PATH}>{usesBalance() ? '残高を見る' : '残りを見る'}</Link>
            )}
          </p>
        )}
        <div className="about">
          <p>
            録音は、あなたが消すまで残り、プロジェクトの参加者が聞けます。録音して文字にすることを、会議の相手に伝えておいてください。
          </p>
        </div>
        {problem && (
          <p className="notice" role="alert">
            {problem}
          </p>
        )}
        <Notice error={choose.error ?? send.error} />
        <div className="actions">
          <button type="button" onClick={() => dialog.current?.close()}>
            やめる
          </button>
          <button
            type="submit"
            className="primary"
            disabled={!chosen || problem !== null || send.isPending}
          >
            議事録を作る
          </button>
        </div>
      </form>
    </dialog>
  );
}

const SHORT = 'この録音の長さには、AIの残りが足りません。';

/** 送ってから断られないように、先に確かめる。サーバーも、同じことを確かめる。 */
function problemOf({ file, type }: Chosen, seconds: number, left = Infinity): string | null {
  if (!type) return '音声か動画のファイルを選んでください。';
  if (!file.size) return '中身のないファイルです。';
  if (file.size > FILE_BYTES_MAX) {
    return `ファイルが大きすぎます（${formatMegabytes(file.size)}）。${formatMegabytes(FILE_BYTES_MAX)}までです。`;
  }
  if (seconds > RECORDING_SECONDS_MAX) {
    return `録音が長すぎます。${formatLength(RECORDING_SECONDS_MAX)}までです。`;
  }
  return seconds > left ? SHORT : null;
}

/** 見積もりなので、細かい数は書かない。 */
const roundDown = (seconds: number) => (seconds < 3600 ? seconds : Math.floor(seconds / 600) * 600);

/** 日時の欄に入れる形。例：2027-01-05T14:00 */
function toField(time: Date): string {
  const local = new Date(time.getTime() - time.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}
