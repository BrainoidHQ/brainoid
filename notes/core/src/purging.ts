import { countMismatches, expireCredits, purgeLogins } from '@brainoid/account';
import { PROJECT_RETENTION_DAYS, USAGE_DAYS } from '@brainoid/contract';
import {
  removeFiles,
  removeOldTrash,
  removeProjectFiles,
  removeUnfinishedFiles,
} from '@brainoid/drive';
import { and, desc, eq, exists, inArray, lt, lte, ne, notExists, or, sql } from 'drizzle-orm';
import { endSuspensions } from './auth/users.ts';
import type { Database } from './db/client.ts';
import {
  agentRuns,
  dailyRefusals,
  dailyWriting,
  noteSnapshots,
  notes,
  noteUpdates,
  projectInvites,
  projects,
  recordings,
  rewrites,
  users,
} from './db/schema.ts';
import { alarm } from './guard/alarms.ts';
import { today } from './limits/writing.ts';
import { purgeConnected } from './outside/connecting.ts';

const DAY = 24 * 60 * 60 * 1000;

export interface Purged {
  projects: number;
  notes: number;
  recordings: number;
  /** ごみ箱に入れて30日たったファイル。 */
  trashed: number;
  invites: number;
  versions: number;
  updates: number;
  rewrites: number;
  logins: number;
  /** 長く使っていない、外部のアプリとの連携。 */
  connections: number;
}

/** 期限の過ぎたものを完全に消す。削除したものは30日。1日1回のジョブから呼ぶ。 */
export async function purgeExpired(db: Database, now = new Date()): Promise<Purged> {
  // 承認したエージェントが、本人が来るのを待たずに、また働けるようにする。
  await endSuspensions(db);
  const limit = new Date(now.getTime() - PROJECT_RETENTION_DAYS * DAY);
  const count = async (query: PromiseLike<unknown[]>) => (await query).length;

  const removed = {
    projects: await count(
      db.transaction(async (tx) => {
        const gone = await tx
          .delete(projects)
          .where(lt(projects.deletedAt, limit))
          .returning({ id: projects.id });
        await removeProjectFiles(
          tx,
          gone.map(({ id }) => id),
        );
        return gone;
      }),
    ),
    notes: await count(
      db.transaction(async (tx) => {
        // 録音の行はノートと一緒に消えるので、ファイルの番号は、先に読んでおく。
        const kept = await tx
          .select({ fileId: recordings.fileId })
          .from(recordings)
          .innerJoin(notes, eq(notes.id, recordings.noteId))
          .where(lt(notes.deletedAt, limit));
        await removeFiles(
          tx,
          kept.flatMap(({ fileId }) => fileId ?? []),
        );
        return tx.delete(notes).where(lt(notes.deletedAt, limit)).returning({ id: notes.id });
      }),
    ),
    // 送っている途中で、画面を閉じた録音。
    recordings: await count(
      db.transaction(async (tx) => {
        const unfinished = await removeUnfinishedFiles(tx, now);
        return tx
          .delete(recordings)
          .where(inArray(recordings.fileId, unfinished))
          .returning({ id: recordings.id });
      }),
    ),
    trashed: await count(removeOldTrash(db, now)),
    invites: await count(
      db
        .delete(projectInvites)
        .where(lt(projectInvites.expiresAt, limit))
        .returning({ id: projectInvites.id }),
    ),
    // 選ばないまま画面を閉じた変更案。本文の写しなので、長くは残さない。
    rewrites: await count(
      db
        .delete(rewrites)
        .where(
          inArray(
            rewrites.runId,
            db
              .select({ id: agentRuns.id })
              .from(agentRuns)
              .where(lt(agentRuns.createdAt, new Date(now.getTime() - DAY))),
          ),
        )
        .returning({ id: rewrites.runId }),
    ),
    // 長く使っていない端末のログインと、登録しないまま離れた人のメールアドレスなど。
    logins: await purgeLogins(db, now, (uid) =>
      exists(db.select({ id: users.id }).from(users).where(eq(users.authUid, uid))),
    ),
    connections: await purgeConnected(db, now),
  };

  // だれが多く使ったかを見分けるためだけのもの。見分けるのに要る日数より長くは残さない。
  const firstDay = sql`${today} - ${USAGE_DAYS - 1}::int`;
  await db.delete(dailyRefusals).where(lt(dailyRefusals.day, firstDay));
  const writer = db.select({ id: users.id }).from(users).where(eq(users.id, dailyWriting.userId));
  // 退会した人の今日の分は、登録し直したときに数えるので、日付が変わるまで残す。
  const isOver = and(lt(dailyWriting.day, today), notExists(writer));
  await db.delete(dailyWriting).where(or(lt(dailyWriting.day, firstDay), isOver));
  // 期限が過ぎた残高は、もう使えない。使わないまま消えたことを、増減の記録に残す。
  await expireCredits(db);
  const mismatches = await countMismatches(db);
  if (mismatches > 0) {
    alarm(
      'balance',
      `AIの残高が増減の記録と一致しないアカウントが${mismatches}件あります。データベースが直接書き換えられたか、計算に不具合があります。手順書の「The balances do not add up」に従って調べてください`,
      { mismatches },
    );
  }

  // 古い版は消すが、ノートごとのいちばん新しい写しは、今の本文そのものなので残す。
  const newest = db.$with('newest').as(
    db
      .selectDistinctOn([noteSnapshots.noteId], {
        noteId: noteSnapshots.noteId,
        id: noteSnapshots.id,
        seq: noteSnapshots.seq,
      })
      .from(noteSnapshots)
      .orderBy(noteSnapshots.noteId, desc(noteSnapshots.seq)),
  );
  // 写しに入っている更新だけを消す。まだ写しにない更新は、どれだけ古くても残す。
  const updates = await db
    .with(newest)
    .delete(noteUpdates)
    .where(
      and(
        lt(noteUpdates.createdAt, limit),
        sql`exists (select 1 from ${newest} where ${and(eq(newest.noteId, noteUpdates.noteId), lte(noteUpdates.seq, newest.seq))})`,
      ),
    )
    .returning({ seq: noteUpdates.seq });
  const versions = await db
    .with(newest)
    .delete(noteSnapshots)
    .where(
      and(
        lt(noteSnapshots.savedAt, limit),
        sql`exists (select 1 from ${newest} where ${and(eq(newest.noteId, noteSnapshots.noteId), ne(newest.id, noteSnapshots.id))})`,
      ),
    )
    .returning({ id: noteSnapshots.id });
  return { ...removed, versions: versions.length, updates: updates.length };
}

export async function databaseGb(db: Database): Promise<number> {
  const { rows } = await db.execute<{ bytes: string }>(
    sql`select pg_database_size(current_database()) as bytes`,
  );
  return Math.round(Number(rows[0]?.bytes ?? 0) / 1024 ** 2) / 1024;
}
