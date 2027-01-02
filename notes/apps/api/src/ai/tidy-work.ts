import { createHash } from 'node:crypto';
import { cancel } from '@brainoid/account';
import {
  isTypeRelation,
  noteKey,
  PRESET_CLASSES,
  type ProjectSummary,
  type ReplyProblem,
} from '@brainoid/contract';
import { definitionsOf, fileIdOf, formatMarkdown } from '@brainoid/document';
import { readWritten } from '@brainoid/document/server';
import { and, asc, eq, isNull, lte, sql } from 'drizzle-orm';
import type { Database, Queryable } from '../db/client.ts';
import {
  agentRuns,
  droppedClasses,
  notes,
  noteTidying,
  projectMembers,
  projects,
  users,
} from '../db/schema.ts';
import type { AskingEnv } from '../env.ts';
import { log } from '../log.ts';
import { readNoteFacts } from '../notes/filling.ts';
import { indexNote } from '../notes/indexing.ts';
import { inProject, TYPES } from '../notes/notes.ts';
import { addPresetClass, listPresetClasses } from '../notes/preset-classes.ts';
import { applyTidied, type Proposal, withoutTidied } from '../notes/tidied.ts';
import { readTidiedRows, TYPE_KEY } from '../notes/tidied-records.ts';
import { isQuoted } from './evidence.ts';
import { type Effort, type Model, ModelError } from './model.ts';
import { DOLLAR, lockBudget, type Run, type RunResult, renewRun, reserve } from './runs.ts';
import { jobOf } from './spending.ts';
import { type KnownClass, namesIn, readTidied, type TidySource, wholeOf } from './tidying.ts';
import type { Place } from './work.ts';

/**
 * 人が書いたノートを、手が止まったころに整える。頼まれなくても働くので、
 * 所有者がオンにしたプロジェクトの、人が書いたノートだけにする。AIやエージェントが書いたものでは動かない。
 */

// ---- 始める ----

const DUE_MAX = 200;
/** 列が混んでいても、これだけは待つ。 */
const QUEUE_WAIT = '3 hours';

/** 毎分の見回りから呼ぶ。整えるころになったノートの仕事を、費用の上限の中で作る。 */
export async function startTidying(db: Database, env: AskingEnv, now: Date): Promise<Run[]> {
  if (env.AI_TIDYING === 'off') return [];
  const due = await db
    .select({ noteId: noteTidying.noteId })
    .from(noteTidying)
    .where(lte(noteTidying.dueAt, now))
    .orderBy(asc(noteTidying.dueAt))
    .limit(DUE_MAX);
  const started: Run[] = [];
  for (const { noteId } of due) {
    try {
      const run = await takeNote(db, env, noteId, now);
      if (run) started.push(run);
    } catch (err) {
      log.error({ err, noteId }, 'ノートの自動整理を開始できませんでした');
      await postpone(db, noteId);
    }
  }
  return started;
}

/** 費用を引かれる人。整えてよいノートでなければnull。 */
async function payerOf(tx: Queryable, noteId: string) {
  const [place] = await tx
    .select({ projectId: projects.id, payerId: users.id })
    .from(notes)
    .innerJoin(
      projects,
      and(
        eq(projects.id, notes.projectId),
        isNull(projects.deletedAt),
        eq(projects.aiEnabled, true),
      ),
    )
    .innerJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, projects.id),
        eq(projectMembers.userId, projects.tidyBy),
        eq(projectMembers.role, 'owner'),
      ),
    )
    .innerJoin(users, and(eq(users.id, projects.tidyBy), isNull(users.disabledAt)))
    .where(
      and(
        eq(notes.id, noteId),
        eq(notes.kind, 'note'),
        isNull(notes.deletedAt),
        isNull(notes.publishedAt),
      ),
    );
  return place ?? null;
}

async function takeNote(
  db: Database,
  env: AskingEnv,
  noteId: string,
  now: Date,
): Promise<Run | null> {
  return db.transaction(async (tx) => {
    const take = () =>
      tx
        .update(noteTidying)
        .set({ dueAt: null })
        .where(and(eq(noteTidying.noteId, noteId), lte(noteTidying.dueAt, now)))
        .returning({ isStopped: noteTidying.isStopped });
    const place = await payerOf(tx, noteId);
    if (!place) {
      await take();
      return null;
    }
    await lockBudget(tx);
    const { projectId, payerId } = place;
    // 費用は、オンにした人の残高から、その人が決めた月の上限の中で引く。
    const budget = await reserve(tx, env, {
      payerId,
      use: 'tidy',
      isAuto: true,
      wanted: env.AI_TIDY_RUN_USD * DOLLAR,
    });
    // いま働いているものが終われば足りる。次の回に、もう一度確かめる。
    if (budget.state === 'wait') return null;
    if (budget.state !== 'open') {
      // 残高か上限が足りなければ休む。足りるようになったら、また整える。
      await postpone(tx, noteId);
      return null;
    }
    const { reserved } = budget;
    const [run] = await tx
      .insert(agentRuns)
      .values({
        ...reserved,
        projectId,
        noteId,
        userId: payerId,
        question: '',
        purpose: 'tidy',
        leaseUntil: sql`now() + ${QUEUE_WAIT}::interval`,
      })
      .onConflictDoNothing()
      .returning();
    if (run) {
      // 索引を作る側は、ノート、予定の順に押さえる。互いに待ち合わないように、こちらも予定を後にする。
      const [taken] = await take();
      if (taken && !taken.isStopped) return run;
      await tx.delete(agentRuns).where(eq(agentRuns.id, run.id));
    }
    // 作れなかったのは、このノートでエージェントが働いているとき。終わってから、次の回に整える。
    await cancel(tx, jobOf(reserved.id));
    return null;
  });
}

const LATER = sql`now() + interval '1 hour'`;
const postpone = (db: Queryable, noteId: string) =>
  db.update(noteTidying).set({ dueAt: LATER }).where(eq(noteTidying.noteId, noteId));

// ---- 働く ----

/** 整えるときに使うモデルと、考える量。返事を書くモデルより軽い。 */
export interface TidyingModel {
  model: Model;
  effort: Effort;
}

const TIME_LIMIT_MS = 2 * 60_000;
const RENEW_MS = 10_000;

const NOTHING_TO_DO: RunResult = { status: 'stopped', cost: 0 };

export async function tidyNote(
  db: Database,
  { model, effort }: TidyingModel,
  run: Run,
  { project, note }: Place,
): Promise<RunResult> {
  // 書いた直後で、まだ反映されていない編集も、人が書いたものとして守る。
  await indexNote(db, note.id);
  const reading = await readNote(db, project, note.id);
  if (!reading) return NOTHING_TO_DO;
  const { source, typeBefore, hash, editedAt } = reading;
  await db
    .update(noteTidying)
    .set({ dueAt: null, tidiedAt: new Date(), textHash: hash })
    .where(eq(noteTidying.noteId, note.id));

  const { isStopped, result } = await read(db, model, effort, run, source);
  const spent = { usage: result.usage, cost: result.cost, model: model.name };
  if (isStopped) return { status: 'stopped', ...spent };
  if (result.problem !== null) {
    await retryLater(db, note.id, editedAt);
    return { status: 'failed', problem: result.problem, ...spent };
  }

  const { type, values } = result.tidied;
  const proposal: Proposal = {
    type: type && { value: type.title, quote: type.quote },
    properties: [...new Set(values.map(({ name }) => name))].map((name) => ({
      name,
      values: values
        .filter((one) => one.name === name)
        .map(({ value, quote }) => ({ value, quote })),
    })),
  };
  // 用意してあるクラスは、初めて使うときに、ノートにする。
  if (type && (await listPresetClasses(db, project)).includes(type.title) && run.userId) {
    await addPresetClass(db, project, run.userId, type.title);
  }
  const whole = wholeOf(source);
  const isApplied = await applyTidied(
    db,
    run.id,
    note.id,
    {
      type: typeBefore,
      isDefined: (title, nameKey) =>
        source.classes
          .find((one) => noteKey(one.title) === noteKey(title))
          ?.properties.some(({ name }) => noteKey(name) === nameKey) ?? false,
      isStillWritten: (quote) => isQuoted(whole, quote),
    },
    proposal,
  );
  return { status: isApplied ? 'done' : 'stopped', ...spent };
}

/** AIに読ませる。オフにされたり、払う人が外れたりしたら、途中でやめる。 */
async function read(db: Database, model: Model, effort: Effort, run: Run, source: TidySource) {
  const stopping = new AbortController();
  const renewing = setInterval(() => {
    renewRun(db, run.id).then(
      ({ stopRequested }) => stopRequested && stopping.abort(),
      (err: unknown) => log.warn({ err, runId: run.id }, '処理中であることを通知できませんでした'),
    );
  }, RENEW_MS);
  const timeout = AbortSignal.timeout(TIME_LIMIT_MS);
  try {
    const result = await readTidied(model, source, {
      limit: run.cost,
      effort,
      signal: AbortSignal.any([stopping.signal, timeout]),
      explain: (error): ReplyProblem | null => {
        if (error instanceof ModelError) return error.problem;
        return timeout.aborted || stopping.signal.aborted ? 'too_long' : null;
      },
    });
    return { isStopped: stopping.signal.aborted, result };
  } finally {
    clearInterval(renewing);
  }
}

/** うまくいかなければ、書いたその日のうちは、1時間ごとに試す。いつまでも繰り返して、費用をかけ続けない。 */
async function retryLater(db: Database, noteId: string, editedAt: Date): Promise<void> {
  const isRecent = Date.now() - editedAt.getTime() < RETRY_MS;
  await db
    .update(noteTidying)
    .set({ textHash: null, ...(isRecent ? { dueAt: LATER } : {}) })
    .where(eq(noteTidying.noteId, noteId));
}
const RETRY_MS = 6 * 3_600_000;

// ---- 読む ----

/** これより短いノートは、まだ書きかけとみなす。 */
const LENGTH_MIN = 30;
const CLASSES_MAX = 60;
const TITLES_MAX = 20_000;

/** 日付だけのタイトル。1日の出来事が混ざるので、型は付けず、話題だけを付ける。 */
const DAY_TITLE = /^\d{4}(?:[-/.]\d{1,2}[-/.]\d{1,2}|年\d{1,2}月\d{1,2}日)(?:[（(].[）)])?$/u;
export const isDayTitle = (title: string): boolean => DAY_TITLE.test(title.normalize('NFKC'));

interface Reading {
  source: TidySource;
  /** 人が決めた型。AIが入れたままならnull。 */
  typeBefore: string | null;
  hash: string;
  editedAt: Date;
}

/** AIに渡すもの。短いか、前に読ませたときから文章が変わっていなければnull。 */
async function readNote(
  db: Database,
  project: ProjectSummary,
  noteId: string,
): Promise<Reading | null> {
  const [note] = await db
    .select()
    .from(notes)
    .where(and(inProject(project), eq(notes.id, noteId)));
  if (note?.kind !== 'note' || note.publishedAt) return null;
  const [planned] = await db.select().from(noteTidying).where(eq(noteTidying.noteId, noteId));
  if (planned?.isStopped) return null;

  const { facts: current, state } = await readNoteFacts(db, noteId);
  const rows = await readTidiedRows(db, noteId);
  const { facts, decided } = withoutTidied(current, rows);
  const text = withoutFiles(formatMarkdown(readWritten(state)));
  // 空白と、やることの印だけを変えても、読ませ直さない。
  const written = text.replace(/^(\s*(?:[-*]\s+)?)\[[ xX]\]/gm, '$1').replace(/\s+/g, '');
  if ([...written].length <= LENGTH_MIN) return null;
  const hash = createHash('sha256')
    .update(JSON.stringify([note.title, facts.type, written]))
    .digest('hex');
  if (planned?.textHash === hash) return null;

  // AIが付けた型は、よりどころの文が残っているうちは変えない。書き足すたびに、型が揺れないように。
  const typeQuote = rows.find(({ nameKey }) => nameKey === TYPE_KEY)?.values[0]?.quote;
  const keepsType =
    facts.type === null &&
    typeQuote !== undefined &&
    isQuoted(wholeOf({ title: note.title, text }), typeQuote);
  const type = keepsType ? current.type : facts.type;

  const isDay = isDayTitle(note.title);
  const properties = facts.properties.map(({ name, values }) => ({
    name,
    values: values.map(withoutFiles),
  }));
  const source: TidySource = {
    title: note.title,
    text,
    facts: { type, properties: isDay ? withValues(properties) : properties },
    writtenOn: dayOf(note.createdAt),
    editedOn: dayOf(note.updatedAt),
    classes: isDay ? [] : await listClasses(db, project),
    ...namesIn({ title: note.title, text }, await listTitles(db, project.id)),
    decided,
  };
  return { source, typeBefore: facts.type, hash, editedAt: note.updatedAt };
}

/** 入れた画像は、説明だけを渡す。AIには見えず、番号を渡しても、できることがない。 */
const withoutFiles = (text: string) =>
  text.replace(/!?\[([^\]]*)\]\(([^)]*)\)/g, (whole, label: string, url: string) =>
    fileIdOf(url) ? label : whole,
  );

const withValues = (properties: TidySource['facts']['properties']) =>
  properties.filter(({ values }) => values.length);

const dayOf = (date: Date) => date.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });

/** いまあるクラスと、まだ使っていない、用意してあるクラス。人が消したものは出さない。 */
async function listClasses(db: Queryable, project: ProjectSummary): Promise<KnownClass[]> {
  const { rows } = await db.execute<{
    title: string;
    count: string;
    properties: { name: string; values: string[] }[] | null;
  }>(sql`
    select class.title, (
      select count(*) from links typed
      join notes source on source.id = typed.source_id and source.deleted_at is null
      where typed.project_id = class.project_id and typed.target_key = class.title_key
        and typed.relation_key in ${TYPES}
    ) as count, (
      select json_agg(json_build_object('name', one.name, 'values', one.values) order by one.position)
      from note_properties one where one.note_id = class.id
    ) as properties
    from notes class
    where class.project_id = ${project.id} and class.kind = 'class' and class.deleted_at is null
    order by count desc, class.title_key
    limit ${CLASSES_MAX}
  `);
  const dropped = await db
    .select({ key: droppedClasses.titleKey })
    .from(droppedClasses)
    .where(eq(droppedClasses.projectId, project.id));
  const droppedKeys = new Set(dropped.map(({ key }) => key));
  const available = new Set(await listPresetClasses(db, project));
  const presets = PRESET_CLASSES.filter(
    ({ title }) => available.has(title) && !droppedKeys.has(noteKey(title)),
  );
  return [
    ...rows.map(({ title, count, properties }) => ({
      title,
      count: Number(count),
      properties: definitionsOf({ type: null, properties: properties ?? [] }),
    })),
    ...presets.map(({ title, properties }) => ({
      title,
      count: 0,
      properties: definitionsOf({
        type: null,
        properties: properties.map(({ name, value }) => ({ name, values: [value] })),
      }),
    })),
  ].filter(({ title }) => !isTypeRelation(title));
}

/** プロジェクトにあるノートの名前。人のノートは、名字だけでも探せるようにする。 */
async function listTitles(
  db: Queryable,
  projectId: string,
): Promise<{ title: string; isPerson: boolean }[]> {
  const { rows } = await db.execute<{ title: string; is_person: boolean }>(sql`
    select note.title, exists (
      select 1 from links typed
      where typed.source_id = note.id and typed.relation_key in ${TYPES}
        and typed.target_key = ${noteKey('人物')}
    ) as is_person
    from notes note
    where note.project_id = ${projectId} and note.kind = 'note' and note.deleted_at is null
    order by note.updated_at desc
    limit ${TITLES_MAX}
  `);
  return rows.map(({ title, is_person: isPerson }) => ({ title, isPerson }));
}
