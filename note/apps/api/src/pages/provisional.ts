import {
  isActiveReply,
  type PageOrigin,
  type PageSummary,
  type ProjectSummary,
  pageKey,
  type UndoneRun,
} from '@brainoid/contract';
import { type Line, takeFacts, withoutTaken } from '@brainoid/document';
import { createDocument } from '@brainoid/document/server';
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { active } from '../ai/runs.ts';
import { publish } from '../bus.ts';
import type { Database, Queryable } from '../db/client.ts';
import { agentRuns, linkSuggestions, pages, pageUpdates } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { clearFills } from './filling.ts';
import { indexPage } from './indexing.ts';
import { keepPages } from './keeping.ts';
import { deletePage, getPage, inProject, summaryColumns, toSummary } from './pages.ts';

/**
 * 「仮」のページ。エージェントが書いて、まだだれも手を付けていないもの。
 * 人が編集するか、ほかのページからリンクすると、通常のページになる（indexing.ts）。
 */

const LISTED = 200;

/** 新しいページを、仮のページとして作る。「著者:: …」と書かれた行は、欄に入れる。同じタイトルのページがあれば、触らずにnullを返す。 */
export async function createProvisionalPage(
  db: Database,
  projectId: string,
  runId: string,
  title: string,
  lines: readonly Line[],
): Promise<string | null> {
  const found = takeFacts(lines);
  const update = createDocument(withoutTaken(lines, found), found.facts);
  const pageId = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(pages)
      .values({
        projectId,
        title,
        titleKey: pageKey(title),
        hasOldFacts: false,
        lastSeq: 1,
        provisionalRunId: runId,
      })
      .onConflictDoNothing()
      .returning({ id: pages.id });
    if (!created) return null;
    await tx.insert(pageUpdates).values({ pageId: created.id, seq: 1, update, runId });
    const recorded = await tx
      .update(agentRuns)
      .set({ writes: sql`array_append(${agentRuns.writes}, ${created.id}::uuid)` })
      .where(and(eq(agentRuns.id, runId), active, eq(agentRuns.stopRequested, false)))
      .returning({ id: agentRuns.id });
    // 止められたあとや、終わったとみなされたあとに、記録に載らないページを増やさない。
    if (!recorded.length) throw new AppError('not_found', 'この仕事は、もう終わっています');
    return created.id;
  });
  if (pageId) await indexPage(db, pageId);
  return pageId;
}

export async function listProvisional(
  db: Queryable,
  project: ProjectSummary,
): Promise<PageSummary[]> {
  const rows = await db
    .select(summaryColumns)
    .from(pages)
    .where(and(inProject(project), isNotNull(pages.provisionalRunId)))
    .orderBy(desc(pages.updatedAt), desc(pages.id))
    .limit(LISTED);
  return rows.map(toSummary);
}

export async function keepPage(
  db: Queryable,
  project: ProjectSummary,
  pageId: string,
): Promise<PageSummary> {
  await getPage(db, project, pageId);
  await keepPages(db, eq(pages.id, pageId));
  return getPage(db, project, pageId);
}

/** 仮のページを、どのエージェントが書いたか。 */
export async function getOrigin(
  db: Queryable,
  project: ProjectSummary,
  pageId: string,
): Promise<PageOrigin | null> {
  const { rows } = await db.execute<{ agent: string | null; created_at: Date }>(sql`
    select agent.title as agent, p.created_at
    from pages p
    left join agent_runs r on r.id = p.provisional_run_id
    left join pages agent on agent.id = r.agent_id and agent.deleted_at is null
    where p.id = ${pageId} and p.project_id = ${project.id} and p.deleted_at is null
      and p.provisional_run_id is not null
  `);
  const [row] = rows;
  return row ? { agent: row.agent, createdAt: new Date(row.created_at).toISOString() } : null;
}

/** その回に作ったページと提案と、入れた値を、まとめて取り消す。人が使い始めたページと、直した値は残す。 */
export async function undoRun(
  db: Database,
  project: ProjectSummary,
  runId: string,
): Promise<UndoneRun> {
  const [run] = await db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.id, runId), eq(agentRuns.projectId, project.id)));
  if (!run?.agentId) throw new AppError('not_found', 'この記録は見つかりません');
  if (isActiveReply(run)) {
    throw new AppError('ai_busy', 'まだ実行中です。終わってから、取り消してください');
  }
  // 書いた直後で、まだ反映されていない編集やリンクも、見落とさないようにする。
  for (const pageId of run.writes) await indexPage(db, pageId);
  const written = run.writes.length
    ? await db
        .select({ id: pages.id, title: pages.title, provisionalRunId: pages.provisionalRunId })
        .from(pages)
        .where(and(inArray(pages.id, run.writes), isNull(pages.deletedAt)))
    : [];
  const kept = written.filter((page) => page.provisionalRunId === null);
  const gone = written.filter((page) => page.provisionalRunId !== null);
  for (const { id } of gone) await deletePage(db, project, id);
  if (run.pageId && run.fills.length) {
    const [filled] = await db
      .select({ id: pages.id })
      .from(pages)
      .where(and(eq(pages.id, run.pageId), isNull(pages.deletedAt)));
    if (filled) await clearFills(db, filled.id, run.fills);
  }
  const withdrawn = await db
    .update(linkSuggestions)
    .set({ status: 'declined' })
    .where(and(eq(linkSuggestions.runId, runId), eq(linkSuggestions.status, 'open')))
    .returning({ pageId: linkSuggestions.pageId });
  await db.update(agentRuns).set({ undoneAt: new Date() }).where(eq(agentRuns.id, runId));
  for (const pageId of new Set([run.agentId, ...withdrawn.map((one) => one.pageId)])) {
    await publish(db, { type: 'replies', pageId });
  }
  return { deleted: gone.length, kept: kept.map((page) => page.title) };
}
