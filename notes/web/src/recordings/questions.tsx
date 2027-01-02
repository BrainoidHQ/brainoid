import {
  dayLabel,
  type Member,
  type MinutesQuestion,
  namedDays,
  type Recording,
  speakerLabel,
} from '@brainoid/notes-contract';
import { scanReferences } from '@brainoid/notes-document';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api.ts';
import { useToday } from '../parts/today.ts';
import { recordingsKey } from './files.ts';
import { PersonForm } from './person-form.tsx';

interface QuestionsProps {
  slug: string;
  noteId: string;
  recording: Recording;
  members: readonly Member[];
}

/** AIにわからなかったことだけを聞く。答えなくても、議事録と、やることは使える。 */
export function Questions({ slug, noteId, recording, members }: QuestionsProps) {
  const { questions } = recording;
  if (!questions.length) return null;
  return (
    <div className="questions">
      <h2>確認したいことがあります</h2>
      <ul>
        {questions.map((question) => (
          <li key={question.id}>
            <Ask
              slug={slug}
              noteId={noteId}
              recordingId={recording.id}
              question={question}
              members={members}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

interface AskProps {
  slug: string;
  noteId: string;
  recordingId: string;
  question: MinutesQuestion;
  members: readonly Member[];
}

function Ask({ slug, noteId, recordingId, question, members }: AskProps) {
  const queries = useQueryClient();
  const answer = useMutation({
    mutationFn: (value: string | null) =>
      api.answerQuestion(slug, noteId, recordingId, question.id, value),
    onSettled: () => queries.invalidateQueries({ queryKey: recordingsKey(slug, noteId) }),
  });
  // 答えた問いは、次の一覧が届くまで残る。2回押させない。
  const isBusy = answer.isPending || answer.isSuccess;
  const give = (value: string | null) => answer.mutate(value);
  return (
    <fieldset disabled={isBusy}>
      {question.kind === 'date' && <AskDay text={question.text} onAnswer={give} />}
      {question.kind === 'speaker' && (
        <>
          <legend>
            「{question.quote}」と話したのはだれですか？
            <small>議事録の「{speakerLabel(question.speaker)}」</small>
          </legend>
          <PersonForm members={members} guess={question.guess} onChoose={give}>
            <button type="button" className="quiet" onClick={() => give(null)}>
              指定しない
            </button>
          </PersonForm>
        </>
      )}
      {question.kind === 'title' && (
        <>
          <legend>ノートの名前を「{question.title}」にしますか？</legend>
          <div className="choices">
            <button type="button" onClick={() => give(question.title)}>
              この名前にする
            </button>
            <button type="button" className="quiet" onClick={() => give(null)}>
              今のままにする
            </button>
          </div>
        </>
      )}
      <Notice error={answer.error} />
    </fieldset>
  );
}

function AskDay({ text, onAnswer }: { text: string; onAnswer(day: string | null): void }) {
  const today = useToday();
  const [isPicking, setPicking] = useState(false);
  const [picked, setPicked] = useState(today);
  return (
    <>
      <legend>「{plain(text)}」の期限はいつですか？</legend>
      <div className="choices">
        {namedDays(today).map(({ name, day }) => (
          <button key={name} type="button" title={dayLabel(day)} onClick={() => onAnswer(day)}>
            {name}
          </button>
        ))}
        {!isPicking && (
          <button type="button" onClick={() => setPicking(true)}>
            ほかの日
          </button>
        )}
        <button type="button" className="quiet" onClick={() => onAnswer(null)}>
          指定しない
        </button>
      </div>
      {isPicking && (
        <form
          className="inline-form"
          onSubmit={(event) => {
            event.preventDefault();
            onAnswer(picked);
          }}
        >
          <input
            type="date"
            aria-label="ほかの日"
            required
            value={picked}
            onChange={(event) => setPicked(event.currentTarget.value)}
          />
          <button type="submit">この日にする</button>
        </form>
      )}
    </>
  );
}

/** リンクの記号を外して、読める文にする。 */
const plain = (text: string) =>
  scanReferences(text).reduceRight(
    (rest, { start, end, target }) =>
      target.kind === 'note' ? rest.slice(0, start) + target.title + rest.slice(end) : rest,
    text,
  );
