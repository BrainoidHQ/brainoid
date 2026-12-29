import { PROJECT_RETENTION_DAYS, USAGE_DAYS } from '@brainoid/contract';
import { and, desc, eq, inArray, lt, lte, ne, notExists, or, sql } from 'drizzle-orm';
import { monthStart } from './ai/runs.ts';
import type { Database } from './db/client.ts';
import {
  agentRuns,
  dailyRefusals,
  dailyWriting,
  pageSnapshots,
  pages,
  pageUpdates,
  projectInvites,
  projects,
  rewrites,
  users,
  withdrawnCosts,
} from './db/schema.ts';
import { today } from './limits/writing.ts';

const DAY = 24 * 60 * 60 * 1000;

export interface Purged {
  projects: number;
  pages: number;
  invites: number;
  versions: number;
  updates: number;
  rewrites: number;
}

/** 期限の過ぎたものを完全に消す。削除したものは30日。1日1回のジョブから呼ぶ。 */
export async function purgeExpired(db: Database, now = new Date()): Promise<Purged> {
  const limit = new Date(now.getTime() - PROJECT_RETENTION_DAYS * DAY);
  const count = async (query: PromiseLike<unknown[]>) => (await query).length;

  const removed = {
    projects: await count(
      db.delete(projects).where(lt(projects.deletedAt, limit)).returning({ id: projects.id }),
    ),
    pages: await count(
      db.delete(pages).where(lt(pages.deletedAt, limit)).returning({ id: pages.id }),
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
  };

  // だれが多く使ったかを見分けるためだけのもの。見分けるのに要る日数より長くは残さない。
  const firstDay = sql`${today} - ${USAGE_DAYS - 1}::int`;
  await db.delete(dailyRefusals).where(lt(dailyRefusals.day, firstDay));
  const writer = db.select({ id: users.id }).from(users).where(eq(users.id, dailyWriting.userId));
  await db.delete(dailyWriting).where(or(lt(dailyWriting.day, firstDay), notExists(writer)));
  await db.delete(withdrawnCosts).where(lt(withdrawnCosts.createdAt, monthStart));

  // 古い版は消すが、ページごとのいちばん新しい写しは、今の本文そのものなので残す。
  const newest = db.$with('newest').as(
    db
      .selectDistinctOn([pageSnapshots.pageId], {
        pageId: pageSnapshots.pageId,
        id: pageSnapshots.id,
        seq: pageSnapshots.seq,
      })
      .from(pageSnapshots)
      .orderBy(pageSnapshots.pageId, desc(pageSnapshots.seq)),
  );
  // 写しに入っている更新だけを消す。まだ写しにない更新は、どれだけ古くても残す。
  const updates = await db
    .with(newest)
    .delete(pageUpdates)
    .where(
      and(
        lt(pageUpdates.createdAt, limit),
        sql`exists (select 1 from ${newest} where ${and(eq(newest.pageId, pageUpdates.pageId), lte(pageUpdates.seq, newest.seq))})`,
      ),
    )
    .returning({ seq: pageUpdates.seq });
  const versions = await db
    .with(newest)
    .delete(pageSnapshots)
    .where(
      and(
        lt(pageSnapshots.savedAt, limit),
        sql`exists (select 1 from ${newest} where ${and(eq(newest.pageId, pageSnapshots.pageId), ne(newest.id, pageSnapshots.id))})`,
      ),
    )
    .returning({ id: pageSnapshots.id });
  return { ...removed, versions: versions.length, updates: updates.length };
}

export async function databaseGb(db: Database): Promise<number> {
  const { rows } = await db.execute<{ bytes: string }>(
    sql`select pg_database_size(current_database()) as bytes`,
  );
  return Math.round(Number(rows[0]?.bytes ?? 0) / 1024 ** 2) / 1024;
}
