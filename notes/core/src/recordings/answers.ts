import {
  isDay,
  MEETING_PEOPLE,
  noteTitleSchema,
  type ProjectSummary,
} from '@brainoid/notes-contract';
import { $nameSpeaker, $setTaskDay, noteLink, type SpeakerName } from '@brainoid/notes-document';
import type { Database, Queryable } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import { eq } from 'drizzle-orm';
import { publish } from '../bus.ts';
import { lockNote } from '../notes/content.ts';
import { editHeld } from '../notes/edit.ts';
import { indexNote } from '../notes/indexing.ts';
import { getNote, renameNote } from '../notes/notes.ts';
import { withAccess } from '../projects/access.ts';
import { recordings } from '../schema.ts';
import { listPeople, readPerson } from './minutes.ts';
import { findRecording } from './recordings.ts';

/** AIにわからなかったことに、人が答える。答えは、その人の編集として本文に入るので、元に戻せて、履歴にも残る。 */

interface Place {
  project: ProjectSummary;
  userId: string;
  noteId: string;
  recordingId: string;
}

/** answerがnullなら、決めないまま、聞くのをやめる。 */
export async function answerQuestion(
  db: Database,
  place: Place,
  questionId: string,
  answer: string | null,
): Promise<void> {
  const { project, userId, noteId, recordingId } = place;
  await getNote(db, project, noteId);
  const { questions } = await findRecording(db, noteId, recordingId);
  const question = questions.find(({ id }) => id === questionId);
  // ほかの人が、先に答えた。
  if (!question) return;
  const settle = (tx: Queryable) => dropQuestions(tx, place, ({ id }) => id === questionId);
  if (answer === null) await withAccess(db, project, userId, settle);
  else if (question.kind === 'speaker') await nameSpeaker(db, place, question.speaker, answer);
  else if (question.kind === 'title') {
    const title = noteTitleSchema.safeParse(answer);
    if (!title.success) {
      throw new AppError('bad_request', title.error.issues[0]?.message ?? '名前を確認してください');
    }
    await renameNote(db, project, userId, noteId, title.data);
    await withAccess(db, project, userId, settle);
  } else {
    if (!isDay(answer)) throw new AppError('bad_request', '日付を読み取れません');
    await withAccess(db, project, userId, async (tx) => {
      await lockNote(tx, noteId);
      // 先に話者の名前が決まると、行の文字が変わる。ノートを押さえてから、いまの文字を読む。
      const now = (await findRecording(tx, noteId, recordingId)).questions.find(
        ({ id }) => id === questionId,
      );
      if (now?.kind !== 'date') return;
      // 人が行を書き換えていたら、日付を書くところがない。聞いたことだけを片付ける。
      await editHeld(tx, noteId, userId, () => void $setTaskDay(now.text, answer));
      await settle(tx);
    });
    await indexNote(db, noteId);
  }
}

/** 話者に名前を付ける。議事録の中の「話者1」も、その名前になる。 */
export async function nameSpeaker(
  db: Database,
  place: Place,
  speaker: number,
  answer: string,
): Promise<void> {
  const { project, userId, noteId, recordingId } = place;
  await getNote(db, project, noteId);
  const person = readPerson(answer, await listPeople(db, project.id));
  if (!person) {
    throw new AppError('bad_request', 'この人はプロジェクトに参加していません');
  }
  await withAccess(db, project, userId, async (tx) => {
    const before = await findRecording(tx, noteId, recordingId);
    if (!before.transcript?.speakers.some((one) => one.speaker === speaker)) {
      throw new AppError('not_found', 'この話者は見つかりません');
    }
    let changed = new Map<string, string | null>();
    await editHeld(
      tx,
      noteId,
      userId,
      () => {
        changed = $nameSpeaker(speaker, person);
      },
      (facts) => facts.add(MEETING_PEOPLE, [noteLink(person.name)]),
    );
    await dropQuestions(
      tx,
      place,
      // 参加者でない人のやることは、いつまでかを聞かない。
      (question) =>
        question.kind === 'speaker'
          ? question.speaker === speaker
          : question.kind === 'date' && changed.get(question.text) === null,
      { speaker, person, changed },
    );
  });
  await indexNote(db, noteId);
}

type Question = Awaited<ReturnType<typeof findRecording>>['questions'][number];

async function dropQuestions(
  tx: Queryable,
  { noteId, recordingId }: Place,
  isSettled: (question: Question) => boolean,
  named?: { speaker: number; person: SpeakerName; changed: Map<string, string | null> },
): Promise<void> {
  const [row] = await tx
    .select()
    .from(recordings)
    .where(eq(recordings.id, recordingId))
    .for('update');
  if (!row) return;
  const { questions, transcript } = row;
  const speakers = transcript?.speakers.map((one) =>
    one.speaker === named?.speaker ? { ...one, name: named.person.name } : one,
  );
  await tx
    .update(recordings)
    .set({
      questions: questions
        .filter((question) => !isSettled(question))
        .map((question) =>
          question.kind === 'date'
            ? { ...question, text: named?.changed.get(question.text) ?? question.text }
            : question,
        ),
      ...(transcript && speakers ? { transcript: { ...transcript, speakers } } : {}),
    })
    .where(eq(recordings.id, recordingId));
  await publish(tx, { type: 'replies', noteId });
}
