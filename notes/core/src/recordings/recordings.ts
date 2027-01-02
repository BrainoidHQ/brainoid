import { cancel, type PlusEnv, users } from '@brainoid/account-core';
import { type Drive, removeFiles, reportUnerased } from '@brainoid/drive-core';
import {
  dayTitle,
  MEETING_CLASS,
  MEETING_DAY,
  noteKey,
  type ProjectSummary,
  RECORDING_SECONDS_MAX,
  type Recording,
  type RecordingAllowance,
  type RecordingStep,
  type StartedRecording,
  type StartRecording,
  type Transcript,
} from '@brainoid/notes-contract';
import { noteLink } from '@brainoid/notes-document';
import { readFacts } from '@brainoid/notes-document/server';
import { megabytesText } from '@brainoid/shared-contract';
import type { Database, Queryable } from '@brainoid/shared-server';
import { AppError, log } from '@brainoid/shared-server';
import { and, asc, eq } from 'drizzle-orm';
import { requireAi } from '../ai/agents.ts';
import {
  type AskingDependencies,
  giveUpAbandoned,
  handOver,
  leftNow,
  listActive,
  lockBudget,
  type Reserved,
  type Run,
  requireBudget,
  requireRoom,
} from '../ai/runs.ts';
import { jobOf } from '../ai/spending.ts';
import { publish } from '../bus.ts';
import { loadDocument } from '../notes/content.ts';
import { editNote } from '../notes/edit.ts';
import { getNote } from '../notes/notes.ts';
import { addPresetClass } from '../notes/preset-classes.ts';
import { recordingBytes } from '../plus.ts';
import { withAccess } from '../projects/access.ts';
import { agentRuns, recordings } from '../schema.ts';
import { affordableSeconds, minutesCost } from './costs.ts';
import { dayIn } from './prompt.ts';

/** ノートに入れた録音。プロジェクトの参加者なら、だれでも聞けて、だれでも議事録を頼める。 */

export interface RecordingDependencies extends AskingDependencies {
  env: AskingDependencies['env'] & PlusEnv;
  /** 置き場の設定がなければnull。 */
  drive: Drive | null;
}

type Row = typeof recordings.$inferSelect;

function requireDrive({ drive }: RecordingDependencies): Drive {
  if (drive?.holds('recordings')) return drive;
  throw new AppError('not_found', 'このサーバーには録音を保存できません');
}

const notFound = () =>
  new AppError('not_found', 'この録音は見つかりません。削除された可能性があります');

const inNote = (noteId: string, recordingId: string) =>
  and(eq(recordings.id, recordingId), eq(recordings.noteId, noteId));

export async function findRecording(
  db: Queryable,
  noteId: string,
  recordingId: string,
): Promise<Row> {
  const [row] = await db.select().from(recordings).where(inNote(noteId, recordingId));
  if (!row) throw notFound();
  return row;
}

function stepOf({ transcript }: Row, run: Run | null): RecordingStep {
  if (!run) return transcript ? 'done' : 'uploading';
  if (run.status !== 'writing') return run.status;
  return transcript ? 'writing' : 'transcribing';
}

const toRecording = (
  row: Row,
  run: Run | null,
  by: string | null,
  project: ProjectSummary,
  userId: string,
): Recording => ({
  id: row.id,
  name: row.name,
  seconds: row.seconds,
  startedAt: row.startedAt.toISOString(),
  by,
  step: stepOf(row, run),
  problem: row.problem ?? run?.problem ?? null,
  hasAudio: row.fileId !== null,
  hasTranscript: row.transcript !== null,
  mayErase: mayErase(row, project, userId),
  questions: row.questions,
});

const mayErase = (row: Row, project: ProjectSummary, userId: string) =>
  row.userId === userId || project.role === 'owner';

export async function listRecordings(
  db: Database,
  project: ProjectSummary,
  userId: string,
  noteId: string,
): Promise<Recording[]> {
  await getNote(db, project, noteId);
  await giveUpAbandoned(db);
  const rows = await db
    .select({ row: recordings, run: agentRuns, by: users.displayName })
    .from(recordings)
    .leftJoin(agentRuns, eq(agentRuns.id, recordings.runId))
    .leftJoin(users, eq(users.id, recordings.userId))
    .where(eq(recordings.noteId, noteId))
    .orderBy(asc(recordings.createdAt));
  return rows.map(({ row, run, by }) => toRecording(row, run, by, project, userId));
}

const findOne = async (
  db: Database,
  project: ProjectSummary,
  userId: string,
  noteId: string,
  recordingId: string,
): Promise<Recording> => {
  const found = await listRecordings(db, project, userId, noteId);
  const recording = found.find(({ id }) => id === recordingId);
  if (!recording) throw notFound();
  return recording;
};

/** いまの残りで、あと何秒の録音から作れるか。1つの大きさは、どこまでか。 */
export async function recordingAllowance(
  { db, env }: RecordingDependencies,
  userId: string,
): Promise<RecordingAllowance> {
  const [left, bytes] = await Promise.all([
    leftNow(db, env, userId),
    recordingBytes(db, env, userId),
  ]);
  return { seconds: affordableSeconds(left), bytes };
}

/** この長さの録音から作るのに要る費用が、まるごと残っていることを確かめる。途中で足りなくなると、何も残らない。 */
async function requireWhole(
  tx: Queryable,
  { env }: RecordingDependencies,
  userId: string,
  seconds: number,
  hasTranscript: boolean,
): Promise<Reserved> {
  const wanted = minutesCost(seconds, hasTranscript);
  const reserved = await requireBudget(tx, env, userId, 'minutes', wanted);
  if (reserved.cost >= wanted) return reserved;
  const minutes = Math.floor(affordableSeconds(reserved.cost) / 60);
  throw new AppError(
    'ai_limit',
    minutes > 0
      ? `AIの残量が足りません。議事録を作成できるのは、あと約${minutes}分の録音までです`
      : 'この録音の議事録を作成するには、AIの残量が足りません',
  );
}

/** 録音を送り始める。送り終えてから断ることのないように、費用の残りを、ここでも確かめる。 */
export async function startRecording(
  deps: RecordingDependencies,
  project: ProjectSummary,
  userId: string,
  noteId: string,
  input: StartRecording,
): Promise<StartedRecording> {
  const { db } = deps;
  const drive = requireDrive(deps);
  requireAi(deps, project);
  const note = await getNote(db, project, noteId);
  if (note.kind !== 'note') {
    throw new AppError('bad_request', '録音を追加できるのは、通常のノートだけです');
  }
  const { name, type, size } = input;
  const limit = await recordingBytes(db, deps.env, userId);
  if (size > limit) {
    throw new AppError(
      'too_large',
      `ファイルが大きすぎます。${megabytesText(limit / 1024 ** 2)}までです`,
    );
  }
  const started = await withAccess(db, project, userId, async (tx) => {
    await lockBudget(tx);
    // 送り終えるのに何分もかかるので、ここでは取り置かずに戻し、議事録を頼んだときに取る。
    const reserved = await requireWhole(tx, deps, userId, input.seconds, false);
    await cancel(tx, jobOf(reserved.id));
    const file = { projectId: project.id, userId, shelf: 'recordings', name, type, size } as const;
    const { id: fileId, upload } = await drive.start(tx, file);
    const [row] = await tx
      .insert(recordings)
      .values({
        noteId,
        fileId,
        userId,
        name,
        seconds: Math.ceil(input.seconds),
        startedAt: new Date(input.startedAt),
      })
      .returning({ id: recordings.id });
    return { id: row?.id ?? '', upload };
  });
  const recording = await findOne(db, project, userId, noteId, started.id);
  return { recording, upload: started.upload };
}

/** 送り終えたか、前に失敗したので、議事録を作ってもらう。費用は、頼んだ人から引く。 */
export async function requestMinutes(
  deps: RecordingDependencies,
  project: ProjectSummary,
  userId: string,
  noteId: string,
  recordingId: string,
): Promise<Recording> {
  const { db } = deps;
  const drive = requireDrive(deps);
  const enqueue = requireAi(deps, project);
  await getNote(db, project, noteId);
  const before = await findRecording(db, noteId, recordingId);
  if (!before.transcript && !(before.fileId && (await drive.finish(db, before.fileId)))) {
    throw new AppError(
      'bad_request',
      '録音がまだ届いていません。もう一度ファイルを選択してください',
    );
  }
  if (before.seconds > RECORDING_SECONDS_MAX) {
    throw new AppError('too_large', '録音が長すぎます。4時間までです');
  }
  const run = await withAccess(db, project, userId, async (tx) => {
    await lockBudget(tx);
    await giveUpAbandoned(tx);
    // 2人が同時に頼んでも、1つだけ作る。もう作ってあれば、同じものを2回足さない。
    const [row] = await tx
      .select({ recording: recordings, status: agentRuns.status })
      .from(recordings)
      .leftJoin(agentRuns, eq(agentRuns.id, recordings.runId))
      .where(inNote(noteId, recordingId))
      .for('update', { of: recordings });
    if (!row) throw notFound();
    if (row.status && !['stopped', 'failed'].includes(row.status)) return null;
    requireRoom(await listActive(tx, project.id));
    const { seconds, transcript } = row.recording;
    const reserved = await requireWhole(tx, deps, userId, seconds, transcript !== null);
    const [created] = await tx
      .insert(agentRuns)
      .values({
        projectId: project.id,
        noteId,
        userId,
        ...reserved,
        question: recordingId,
        purpose: 'minutes',
      })
      .returning();
    const run = created as Run;
    await tx
      .update(recordings)
      .set({ runId: run.id, problem: null })
      .where(eq(recordings.id, recordingId));
    await publish(tx, { type: 'replies', noteId });
    return run;
  });
  if (run) {
    await handOver(db, enqueue, run);
    await describeMeeting(db, project, userId, noteId, before.startedAt).catch((err: unknown) => {
      // 型と開催日は、あとからでも書ける。議事録は、そのまま作る。
      log.warn({ err, noteId }, '会議のプロパティを入力できませんでした');
    });
  }
  return findOne(db, project, userId, noteId, recordingId);
}

/** 型がまだなければ「会議」にし、開催日が空なら書く。すでに書いてあるものは、変えない。 */
async function describeMeeting(
  db: Database,
  project: ProjectSummary,
  userId: string,
  noteId: string,
  startedAt: Date,
): Promise<void> {
  const { document } = await loadDocument(db, noteId);
  const facts = readFacts(document.encode());
  document.destroy();
  if (facts.type !== null && noteKey(facts.type) !== noteKey(MEETING_CLASS)) return;
  if (facts.type === null) await addPresetClass(db, project, userId, MEETING_CLASS);
  await editNote(
    db,
    noteId,
    userId,
    () => {},
    (store) => {
      const { type, properties } = store.read();
      if (type === null) store.setType(MEETING_CLASS);
      const day = properties.find(({ name }) => noteKey(name) === noteKey(MEETING_DAY));
      if (!day?.values.length) store.add(MEETING_DAY, [noteLink(dayTitle(dayIn(startedAt)))]);
    },
  );
}

/** 作っている途中でやめる。録音と、できていた文字起こしは残る。 */
export async function stopMinutes(
  db: Database,
  project: ProjectSummary,
  userId: string,
  noteId: string,
  recordingId: string,
): Promise<void> {
  await getNote(db, project, noteId);
  await withAccess(db, project, userId, async (tx) => {
    await requestStop(tx, await findRecording(tx, noteId, recordingId));
  });
}

async function requestStop(tx: Queryable, { runId }: Row): Promise<void> {
  if (!runId) return;
  await tx.update(agentRuns).set({ stopRequested: true }).where(eq(agentRuns.id, runId));
}

export async function getTranscript(
  db: Database,
  project: ProjectSummary,
  noteId: string,
  recordingId: string,
): Promise<Transcript> {
  await getNote(db, project, noteId);
  const { transcript } = await findRecording(db, noteId, recordingId);
  if (!transcript) throw new AppError('not_found', 'この録音は、まだ文字起こしされていません');
  return transcript;
}

/** 録音を聞くための、短い間だけ使えるURL。 */
export async function getAudio(
  deps: RecordingDependencies,
  project: ProjectSummary,
  noteId: string,
  recordingId: string,
): Promise<{ url: string }> {
  const drive = requireDrive(deps);
  await getNote(deps.db, project, noteId);
  const { fileId } = await findRecording(deps.db, noteId, recordingId);
  const url = fileId && (await drive.linkTo(deps.db, fileId));
  if (!url) throw new AppError('not_found', 'この録音は、すでに削除されています');
  return { url };
}

/**
 * 録音を消す。ゴミ箱には入らず、元に戻せない。会議の声なので、消したいと思ったときに、すぐに消えるようにする。
 * audioなら、録音だけを消して、文字起こしを残す。
 */
export async function eraseRecording(
  deps: RecordingDependencies,
  project: ProjectSummary,
  userId: string,
  noteId: string,
  recordingId: string,
  only: 'audio' | 'all',
): Promise<void> {
  const { db, drive } = deps;
  await getNote(db, project, noteId);
  await withAccess(db, project, userId, async (tx, held) => {
    const row = await findRecording(tx, noteId, recordingId);
    if (!mayErase(row, held, userId)) {
      throw new AppError(
        'forbidden',
        '録音を削除できるのは、追加した人とプロジェクトの所有者だけです',
      );
    }
    if (only === 'audio' && !row.transcript) {
      throw new AppError(
        'bad_request',
        '文字起こしが終わっていないため、音声だけを削除することはできません',
      );
    }
    if (only === 'all') {
      await requestStop(tx, row);
      await tx.delete(recordings).where(eq(recordings.id, recordingId));
    } else await tx.update(recordings).set({ fileId: null }).where(eq(recordings.id, recordingId));
    if (row.fileId) await removeFiles(tx, [row.fileId]);
    await publish(tx, { type: 'replies', noteId });
  });
  // すぐに消す。置き場につながらなくても、1日1回の片付けで、もう一度消す。
  await drive?.sweep(db, reportUnerased);
}
