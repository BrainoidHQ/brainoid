import {
  type NoteSummary,
  RECORDING_SECONDS_MAX,
  type RecordingAllowance,
} from '@brainoid/notes-contract';
import { megabytesText } from '@brainoid/shared-contract';
import { usesBalance } from '@brainoid/shared-web/ai.ts';
import { BALANCE_PATH, PLUS_PATH } from '@brainoid/shared-web/links.ts';
import { formatBytes, formatLength } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { getPlus } from '@brainoid/shared-web/plus.ts';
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
  const problem = chosen && problemOf(chosen, seconds, allowance.data);
  const plus = getPlus()?.recordings;
  const limit = allowance.data?.bytes ?? Infinity;
  const size = chosen?.file.size ?? 0;
  const fitsWithPlus = plus && size > limit && size <= plus.mb * 1024 ** 2;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (chosen && !problem) send.mutate(chosen);
  }
  return (
    <dialog ref={dialog} className="recording-dialog" aria-labelledby={titleId} onClose={onClose}>
      <h2 id={titleId}>録音から議事録を作成</h2>
      <form onSubmit={submit}>
        <div className="about">
          <p>
            会議の録音を文字に起こし、決まったことややることをノートに追記します。ボイスメモや会議アプリの録画ファイルを使えます。
          </p>
        </div>
        <label className="file-field">
          録音ファイル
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
        {choose.isPending && <p role="status">長さを確認しています…</p>}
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
                  このブラウザでは長さを読み取れませんでした。おおよその長さを、少し長めに入力してください。
                </small>
              </label>
            ) : (
              <p>長さは{formatLength(chosen.seconds)}です。</p>
            )}
            <label>
              会議の開始日時
              <input
                type="datetime-local"
                required
                value={startedAt}
                onChange={(event) => setStartedAt(event.currentTarget.value)}
              />
              <small>「来週の水曜」などの言葉を、この日を基準に日付へ変換します。</small>
            </label>
          </>
        )}
        {left !== undefined && (
          <p className="remaining">
            {left < 60
              ? 'AIの残量がありません。'
              : `現在の残量で作成できるのは、あと約${formatLength(roundDown(left))}の録音までです。`}
            {problem === SHORT && (
              <Link to={BALANCE_PATH}>{usesBalance() ? '残高を見る' : '残りの利用枠を見る'}</Link>
            )}
          </p>
        )}
        <div className="about">
          <p>
            録音は、あなたが削除するまで保存され、プロジェクトの参加者が再生できます。録音と文字起こしをすることを、事前に会議の相手へ伝えておいてください。
          </p>
        </div>
        {problem && (
          <p className="notice" role="alert">
            {problem}
            {fitsWithPlus && (
              <Link to={PLUS_PATH}>Brainoid Plusなら{megabytesText(plus.mb)}まで</Link>
            )}
          </p>
        )}
        <Notice error={choose.error ?? send.error} />
        <div className="actions">
          <button type="button" onClick={() => dialog.current?.close()}>
            キャンセル
          </button>
          <button
            type="submit"
            className="primary"
            disabled={!chosen || problem !== null || send.isPending}
          >
            議事録を作成
          </button>
        </div>
      </form>
    </dialog>
  );
}

const SHORT = 'この長さの録音には、AIの残量が足りません。';

/** 送ってから断られないように、先に確かめる。サーバーも、同じことを確かめる。 */
function problemOf(
  { file, type }: Chosen,
  seconds: number,
  { seconds: left, bytes: limit }: RecordingAllowance = { seconds: Infinity, bytes: Infinity },
): string | null {
  if (!type) return '音声か動画のファイルを選択してください。';
  if (!file.size) return '空のファイルです。';
  if (file.size > limit) {
    return `ファイルが大きすぎます（${formatBytes(file.size)}）。${formatBytes(limit)}までです。`;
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
