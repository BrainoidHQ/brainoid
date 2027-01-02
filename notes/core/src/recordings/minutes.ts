import { usernamesOf, users } from '@brainoid/account-core';
import type { Drive } from '@brainoid/drive-core';
import {
  MEETING_PEOPLE,
  MINUTES_QUESTIONS_MAX,
  type MinutesQuestion,
  noteKey,
  noteTitleSchema,
  type ReplyProblem,
  type Transcript,
} from '@brainoid/notes-contract';
import {
  $addMinutes,
  $nameSpeaker,
  type Line,
  linkedTitles,
  noteLink,
  readMinutes,
  type SpeakerName,
  speakersIn,
  undatedTasks,
} from '@brainoid/notes-document';
import { editDocument } from '@brainoid/notes-document/server';
import type { Database, Queryable } from '@brainoid/shared-server';
import { log, timed } from '@brainoid/shared-server';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { readText } from '../ai/context.ts';
import { type Model, ModelError } from '../ai/model.ts';
import type { Usage } from '../ai/pricing.ts';
import type { Place } from '../ai/runs.ts';
import {
  active,
  announce,
  finishRun,
  type NoteRun,
  type RunResult,
  renewRun,
  TooLong,
} from '../ai/runs.ts';
import { Talk } from '../ai/talk.ts';
import { appendUpdate, loadDocument, lockNote } from '../notes/content.ts';
import { indexNote } from '../notes/indexing.ts';
import { existingTitles } from '../notes/notes.ts';
import { holdRun } from '../projects/access.ts';
import { noteNotFound } from '../projects/missing.ts';
import { agentRuns, notes, projectMembers, recordings } from '../schema.ts';
import { minutesCost } from './costs.ts';
import { AudioError, type Listener } from './listening.ts';
import { buildMinutesPrompt, MINUTES_SYSTEM, readWrittenMinutes } from './prompt.ts';
import { toUtterances } from './voices.ts';

/**
 * 録音を文字にし、議事録を書いて、ノートに足す。
 *
 * 文字起こしは、議事録を書く前に保存する。書くところで失敗しても、もう一度文字にする費用はかからない。
 * 本文に足すのと、仕事を終えた印を付けるのは、1つのトランザクションで済ませる。途中で落ちても、2回は足さない。
 */

/** 録音を聞くのに要るもの。 */
export interface Ears {
  listener: Listener;
  drive: Drive;
}

/** Cloud TasksとCloud Runが待つのは10分まで。その前に、自分で終える。 */
const TIME_LIMIT_MS = 9 * 60_000;
const RENEW_INTERVAL_MS = 5_000;
const MEMO_CHARACTERS = 8_000;
/** 話に出てきたかもしれないノートを、いくつまで教えるか。 */
const TITLES_MAX = 60;
const QUOTE_MAX = 60;
/** 画面が付けた、仮の名前。 */
export const TEMPORARY_TITLE = /^\d{4}年\d{1,2}月\d{1,2}日 \d{1,2}:\d{2}の会議(?: \d+)?$/u;

type RecordingRow = typeof recordings.$inferSelect;

export async function makeMinutes(
  db: Database,
  model: Model,
  ears: Ears | null,
  run: NoteRun,
  place: Place,
): Promise<RunResult> {
  const [recording] = await db.select().from(recordings).where(eq(recordings.runId, run.id));
  if (!recording) return { status: 'stopped', cost: 0 };
  // 前の回が途中で落ちていたら、そこで使った分は、わからない。多めに見ておく。
  const lost = minutesCost(recording.seconds, false) - minutesCost(recording.seconds, true);
  const spent = { cost: (run.attempts - 1) * lost, listening: 0 };
  let usage: Usage | undefined;
  const result = (rest: Omit<RunResult, 'cost'>): RunResult => ({
    ...rest,
    ...(usage ? { usage } : {}),
    cost: Math.ceil(spent.cost + spent.listening),
  });

  const abort = new AbortController();
  let isStopped = false;
  const checking = setInterval(() => {
    renewRun(db, run.id)
      .then(({ stopRequested }) => {
        if (!stopRequested) return;
        isStopped = true;
        abort.abort();
      })
      .catch((err: unknown) =>
        log.warn({ err, runId: run.id }, '処理中であることを通知できませんでした'),
      );
  }, RENEW_INTERVAL_MS);
  const timeout = setTimeout(() => abort.abort(new TooLong()), TIME_LIMIT_MS);
  try {
    const transcript =
      recording.transcript ??
      (await listen(db, ears, run, recording, abort.signal, (cost) => {
        spent.listening += cost;
      }));
    if (!transcript) return result({ status: 'stopped' });
    const people = await listPeople(db, place.project.id);
    let text = '';
    const memo = (await readText(db, run.noteId, MEMO_CHARACTERS)).text;
    const said = transcript.utterances.map((one) => one.text).join('\n');
    const talk = new Talk({
      model,
      system: MINUTES_SYSTEM,
      prompt: buildMinutesPrompt({
        title: place.note.title,
        startedAt: recording.startedAt,
        memo,
        members: people,
        titles: await listMentioned(db, place, `${memo}\n${said}`),
        utterances: transcript.utterances,
      }),
      tools: [],
      limit: run.cost - spent.listening,
      turnsMax: 1,
      signal: abort.signal,
      onText: (part) => {
        text += part;
      },
      runTool: async () => 'その道具はありません。',
    });
    let problem: ReplyProblem | null;
    try {
      problem = await talk.run();
    } finally {
      usage = talk.total();
      spent.cost += talk.cost();
    }
    const written = problem ? null : readWrittenMinutes(text);
    if (!written) return result({ status: 'failed', problem: problem ?? 'busy' });
    const ending = { model: model.name, ...result({ status: 'done' }) };
    const isAdded = await addMinutes(
      db,
      run,
      place,
      { recording, transcript, written, people },
      ending,
    );
    return isAdded ? ending : result({ status: 'stopped' });
  } catch (error) {
    if (isStopped) return result({ status: 'stopped' });
    if (error instanceof AudioError) {
      const { problem, seconds } = error;
      await db
        .update(recordings)
        // 測った長さを残すと、もう一度頼んだときに、足りるだけの枠を取れる。
        .set({ problem, ...(seconds ? { seconds: Math.ceil(seconds) } : {}) })
        .where(eq(recordings.id, recording.id));
      return result({ status: 'failed' });
    }
    if (error instanceof ModelError) {
      log.error({ err: error, runId: run.id }, '録音から議事録を作成できませんでした');
      return result({ status: 'failed', problem: error.problem });
    }
    if (abort.signal.reason instanceof TooLong) {
      return result({ status: 'failed', problem: 'too_long' });
    }
    throw error;
  } finally {
    clearInterval(checking);
    clearTimeout(timeout);
    abort.abort();
  }
}

/** 文字にして、保存する。録音がもうなければnull。 */
async function listen(
  db: Database,
  ears: Ears | null,
  run: NoteRun,
  recording: RecordingRow,
  signal: AbortSignal,
  onSpent: (cost: number) => void,
): Promise<Transcript | null> {
  const source = recording.fileId && (await ears?.drive.sourceOf(db, recording.fileId));
  if (!source || !ears) return null;
  const { seconds } = recording;
  const heard = await ears.listener.listen(source, { seconds, signal, onSpent });
  return db.transaction(async (tx) => {
    // 2つの録音を同時に聞いても、番号が重ならないように、ノートごとに順に番号を振る。
    await lockNote(tx, run.noteId);
    const others = await tx
      .select({ transcript: recordings.transcript })
      .from(recordings)
      .where(and(eq(recordings.noteId, run.noteId), ne(recordings.id, recording.id)));
    const used = Math.max(
      0,
      ...others.flatMap(({ transcript }) => transcript?.speakers.map((one) => one.speaker) ?? []),
    );
    const utterances = toUtterances(heard.words).map((one) => ({
      ...one,
      speaker: one.speaker + used,
    }));
    const numbers = [...new Set(utterances.map(({ speaker }) => speaker))].toSorted(
      (a, b) => a - b,
    );
    const transcript = {
      utterances,
      speakers: numbers.map((speaker) => ({ speaker, name: null })),
    };
    const saved = await tx
      .update(recordings)
      .set({ transcript, seconds: Math.ceil(heard.seconds), problem: null })
      .where(eq(recordings.id, recording.id))
      .returning({ id: recordings.id });
    await announce(tx, run);
    return saved.length ? transcript : null;
  });
}

export interface Person {
  id: string;
  username: string;
  name: string;
}

/** プロジェクトの参加者。ユーザー名をまだ決めていない人は、メンションできないので入らない。 */
export async function listPeople(db: Queryable, projectId: string): Promise<Person[]> {
  const members = await db
    .select({ id: users.id, name: users.displayName })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(eq(projectMembers.projectId, projectId));
  const names = await usernamesOf(
    db,
    members.map(({ id }) => id),
  );
  return members.flatMap(({ id, name }) => {
    const username = names.get(id)?.[0];
    return username ? [{ id, username, name }] : [];
  });
}

/** '@ユーザー名' なら参加者、ほかはその名前の人。いないユーザー名ならnull。 */
export function readPerson(text: string, people: readonly Person[]): SpeakerName | null {
  if (!/^[@＠]/u.test(text)) return { name: text, username: null };
  const key = noteKey(text.slice(1));
  const person = people.find(({ username }) => noteKey(username) === key);
  return person ? { name: person.name, username: person.username } : null;
}

/** メモか会話に名前が出てくるノート。1文字の名前は、たまたま同じになりやすいので探さない。 */
async function listMentioned(db: Database, { project, note }: Place, text: string) {
  const rows = await db
    .select({ title: notes.title })
    .from(notes)
    .where(
      and(
        eq(notes.projectId, project.id),
        isNull(notes.deletedAt),
        eq(notes.kind, 'note'),
        ne(notes.id, note.id),
        sql`char_length(${notes.titleKey}) > 1`,
        sql`position(${notes.titleKey} in ${noteKey(text)}) > 0`,
      ),
    )
    .orderBy(sql`char_length(${notes.titleKey}) desc`)
    .limit(TITLES_MAX);
  return rows.map(({ title }) => title);
}

interface Found {
  recording: RecordingRow;
  transcript: Transcript;
  written: NonNullable<ReturnType<typeof readWrittenMinutes>>;
  people: readonly Person[];
}

/** 議事録を、ノートに足す。待っている間に録音が消されたか、止められていれば、何もしないでfalse。 */
async function addMinutes(
  db: Database,
  run: NoteRun,
  { project, note }: Place,
  { recording, transcript, written, people }: Found,
  ending: RunResult,
): Promise<boolean> {
  const linked = await existingTitles(db, project, linkedTitles(written.markdown), note.id);
  const known = new Set(linked.map(noteKey));
  const usernames = new Set(people.map(({ username }) => noteKey(username)));
  const lines = readMinutes(written.markdown, {
    hasNote: (title) => known.has(noteKey(title)),
    isMember: (name) => usernames.has(noteKey(name)),
  });
  const heard = new Set(transcript.speakers.map(({ speaker }) => speaker));
  const guesses = new Map<number, string>();
  const named = new Map<number, SpeakerName>();
  for (const { speaker, name, isGuess } of written.speakers) {
    const person = heard.has(speaker) && !/[[\]]/.test(name) ? readPerson(name, people) : null;
    if (!person) continue;
    if (isGuess) guesses.set(speaker, name);
    else named.set(speaker, person);
  }
  const questions = askAbout(note.title, lines, transcript, { written, guesses, named });
  const isAdded = await db.transaction(async (tx) => {
    await holdRun(tx, run.id);
    await lockNote(tx, note.id);
    const [going] = await tx
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(and(eq(agentRuns.id, run.id), eq(agentRuns.stopRequested, false), active))
      .for('update');
    if (!going) return false;
    const [kept] = await tx
      .update(recordings)
      .set({
        questions,
        problem: null,
        transcript: {
          ...transcript,
          speakers: transcript.speakers.map(({ speaker, name }) => ({
            speaker,
            name: named.get(speaker)?.name ?? name,
          })),
        },
      })
      .where(eq(recordings.id, recording.id))
      .returning({ id: recordings.id });
    if (!kept) return false;
    const { document, seq } = await loadDocument(tx, note.id);
    const update = timed(() =>
      editDocument(
        seq > 0 ? document.encode() : null,
        () => {
          $addMinutes(lines);
          for (const [speaker, person] of named) $nameSpeaker(speaker, person);
        },
        (facts) => {
          const met = [...named.values()].map(({ name }) => noteLink(name));
          if (met.length) facts.add(MEETING_PEOPLE, met);
        },
      ),
    );
    document.destroy();
    if (update && (await appendUpdate(tx, note.id, update, null, run.id)) === null) {
      throw noteNotFound();
    }
    await finishRun(tx, run, ending);
    return true;
  });
  if (isAdded) await indexNote(db, note.id);
  return isAdded;
}

/** わからなかったことを、1つずつ、種類を替えながら聞く。答えると、いちばん役に立つものから並べる。 */
function askAbout(
  noteTitle: string,
  lines: readonly Line[],
  { utterances }: Transcript,
  {
    written,
    guesses,
    named,
  }: Pick<Found, 'written'> & {
    guesses: ReadonlyMap<number, string>;
    named: ReadonlyMap<number, SpeakerName>;
  },
): MinutesQuestion[] {
  const id = () => crypto.randomUUID();
  const dates = undatedTasks(lines).map((text) => ({ id: id(), kind: 'date' as const, text }));
  const speakers = speakersIn(lines)
    .filter((speaker) => !named.has(speaker) && utterances.some((one) => one.speaker === speaker))
    .map((speaker) => ({
      id: id(),
      kind: 'speaker' as const,
      speaker,
      quote: quoteOf(speaker, utterances),
      guess: guesses.get(speaker) ?? null,
    }));
  const title = noteTitleSchema.safeParse(written.title).data;
  const titles =
    title && TEMPORARY_TITLE.test(noteTitle) ? [{ id: id(), kind: 'title' as const, title }] : [];
  const questions: MinutesQuestion[] = [];
  for (let n = 0; n < MINUTES_QUESTIONS_MAX; n++) {
    questions.push(...[dates, speakers, titles].flatMap((list) => list[n] ?? []));
  }
  return questions.slice(0, MINUTES_QUESTIONS_MAX);
}

/** だれの声かを思い出せるように、その人の、中身のある発言を1つ選ぶ。 */
function quoteOf(speaker: number, utterances: Transcript['utterances']): string {
  const said = utterances.filter((one) => one.speaker === speaker).map(({ text }) => text);
  const [longest = ''] = said.toSorted((a, b) => b.length - a.length);
  const letters = [...(said.find((text) => text.length >= 12) ?? longest)];
  return letters.length > QUOTE_MAX ? `${letters.slice(0, QUOTE_MAX).join('')}…` : letters.join('');
}
