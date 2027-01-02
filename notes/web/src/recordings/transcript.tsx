import {
  type Member,
  type Recording,
  speakerLabel,
  type Utterance,
} from '@brainoid/notes-contract';
import { formatLength, formatPosition, formatTime } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../api.ts';
import { recordingsKey } from './files.ts';
import { PersonForm } from './person-form.tsx';

interface TranscriptDialogProps {
  slug: string;
  noteId: string;
  recording: Recording;
  members: readonly Member[];
  onClose(): void;
}

/** 議事録のもとになった会話。時刻を押すと、その場所から聞ける。 */
export function TranscriptDialog(props: TranscriptDialogProps) {
  const { slug, noteId, recording, members, onClose } = props;
  const { id, hasAudio } = recording;
  const dialog = useRef<HTMLDialogElement>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const titleId = useId();
  const queries = useQueryClient();
  const [naming, setNaming] = useState<Utterance | null>(null);
  useEffect(() => dialog.current?.showModal(), []);
  const key = [...recordingsKey(slug, noteId), id];
  const transcript = useQuery({
    queryKey: [...key, 'transcript'],
    queryFn: () => api.getTranscript(slug, noteId, id),
  });
  const sound = useQuery({
    queryKey: [...key, 'audio'],
    queryFn: () => api.getAudio(slug, noteId, id),
    enabled: hasAudio,
    // URLは短い間しか使えない。開くたびに、もらい直す。
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const name = useMutation({
    mutationFn: ({ speaker, who }: { speaker: number; who: string }) =>
      api.nameSpeaker(slug, noteId, id, speaker, who),
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: recordingsKey(slug, noteId) });
      setNaming(null);
    },
  });

  /** URLの期限が切れたら、もらい直して、聞いていたところから続ける。 */
  const resumeAt = useRef<number | null>(null);
  function listenFrom(seconds: number) {
    if (!audio.current) return;
    audio.current.currentTime = seconds;
    void audio.current.play().catch(() => {});
  }
  const names = new Map(transcript.data?.speakers.map(({ speaker, name }) => [speaker, name]));
  return (
    <dialog ref={dialog} className="transcript" aria-labelledby={titleId} onClose={onClose}>
      <header>
        <h2 id={titleId}>文字起こし</h2>
        <button type="button" onClick={() => dialog.current?.close()}>
          閉じる
        </button>
      </header>
      <p className="about">
        {formatTime(recording.startedAt)}、{formatLength(recording.seconds)}
        。AIによる文字起こしのため、聞き間違いが含まれることがあります。
      </p>
      {hasAudio && (
        // biome-ignore lint/a11y/useMediaCaption: 話している言葉は、すぐ下に並べている
        <audio
          ref={audio}
          controls
          preload="metadata"
          aria-label="録音"
          src={sound.data?.url}
          onError={({ currentTarget }) => {
            if (!sound.data || resumeAt.current !== null) return;
            resumeAt.current = currentTarget.currentTime;
            void sound.refetch();
          }}
          onLoadedMetadata={() => {
            if (resumeAt.current) listenFrom(resumeAt.current);
            resumeAt.current = null;
          }}
        />
      )}
      <Notice error={transcript.error ?? sound.error ?? name.error} />
      <ol>
        {transcript.data?.utterances.map((utterance) => {
          const { at, speaker, text } = utterance;
          const label = speakerLabel(speaker, names.get(speaker));
          return (
            <li key={`${at}-${speaker}-${text}`}>
              {hasAudio ? (
                <button
                  type="button"
                  className="quiet at"
                  aria-label={`${formatPosition(at)}から再生`}
                  onClick={() => listenFrom(at)}
                >
                  {formatPosition(at)}
                </button>
              ) : (
                <span className="at">{formatPosition(at)}</span>
              )}
              <div>
                <button
                  type="button"
                  className="quiet speaker"
                  title="名前を付ける"
                  aria-expanded={naming === utterance}
                  onClick={() => setNaming(naming === utterance ? null : utterance)}
                >
                  {label}
                </button>
                {naming === utterance && (
                  <fieldset disabled={name.isPending}>
                    <legend>「{label}」はだれですか？</legend>
                    <PersonForm
                      members={members}
                      guess={null}
                      onChoose={(who) => name.mutate({ speaker, who })}
                    >
                      <button type="button" className="quiet" onClick={() => setNaming(null)}>
                        キャンセル
                      </button>
                    </PersonForm>
                  </fieldset>
                )}
                <p>{text}</p>
              </div>
            </li>
          );
        })}
      </ol>
    </dialog>
  );
}
