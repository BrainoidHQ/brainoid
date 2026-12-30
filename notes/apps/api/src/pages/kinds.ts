import type { PageKind, PageSummary, ProjectSummary } from '@brainoid/contract';
import { and, eq } from 'drizzle-orm';
import { haltAgent } from '../ai/agents.ts';
import { publish } from '../bus.ts';
import type { Database } from '../db/client.ts';
import { pages } from '../db/schema.ts';
import { pageNotFound } from '../http/errors.ts';
import { announcePage, indexPage } from './indexing.ts';
import { getPage, inProject } from './pages.ts';

/**
 * ページの種類を変える。本文には触らない。
 * エージェントにしても、所有者が承認するまでは動かない。やめたら、承認も取り消す。
 */
export async function changeKind(
  db: Database,
  project: ProjectSummary,
  pageId: string,
  kind: PageKind,
): Promise<PageSummary> {
  const isChanged = await db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(pages)
      .where(and(inProject(project), eq(pages.id, pageId)))
      .for('update');
    if (!before) throw pageNotFound();
    if (before.kind === kind) return false;
    await tx
      .update(pages)
      // 「著者:: 」の行の意味が変わるので、本文の写しを作り直す。種類を決めたら、使うと決めたということ。
      .set({ kind, indexedSeq: 0, provisionalRunId: null })
      .where(eq(pages.id, pageId));
    if (before.kind === 'agent') await haltAgent(tx, pageId);
    await publish(tx, { type: 'page', pageId });
    await announcePage(tx, before);
    return true;
  });
  if (isChanged) await indexPage(db, pageId);
  return getPage(db, project, pageId);
}
