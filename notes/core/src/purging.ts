import type { PlusEnv } from '@brainoid/account-core';
import { removeFiles, removeProjectFiles, removeUnfinishedFiles } from '@brainoid/drive-core';
import { PROJECT_RETENTION_DAYS } from '@brainoid/notes-contract';
import type { Database } from '@brainoid/shared-server';
import { and, desc, eq, inArray, lt, lte, ne, sql } from 'drizzle-orm';
import { purgeConnected } from './outside/connecting.ts';
import { isVersionOver } from './plus.ts';
import {
  agentRuns,
  noteSnapshots,
  notes,
  noteUpdates,
  projectInvites,
  projects,
  recordings,
  rewrites,
} from './schema.ts';

const DAY = 24 * 60 * 60 * 1000;

/** 削除して30日たったノートとプロジェクト、残す日数を過ぎた版、使わないまま残ったものを消す。消した数を返す。 */
export async function purgeNotes(db: Database, env: PlusEnv, now: Date) {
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
    /** 長く使っていない、外部のアプリとの連携。 */
    connections: await purgeConnected(db, now),
  };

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
  const isOld = sql`exists (select 1 from ${newest} where ${and(eq(newest.noteId, noteSnapshots.noteId), ne(newest.id, noteSnapshots.id))})`;
  const versions = await db
    .with(newest)
    .delete(noteSnapshots)
    .where(and(isVersionOver(db, env, now), isOld))
    .returning({ id: noteSnapshots.id });
  // 長く残す版は、読むのに要る文字だけにする。stateは、今の本文を早く開くためだけのもの。
  await db
    .with(newest)
    .update(noteSnapshots)
    .set({ state: new Uint8Array() })
    .where(
      and(lt(noteSnapshots.savedAt, limit), sql`octet_length(${noteSnapshots.state}) > 0`, isOld),
    );
  return { ...removed, versions: versions.length, updates: updates.length };
}
