import {
  AGENT_TYPES,
  type LinkSuggestion,
  type ProjectSummary,
  pageKey,
  pageTitleSchema,
  TYPE_RELATIONS,
} from '@brainoid/contract';
import { isRelationName } from '@brainoid/document';
import { and, asc, eq, sql } from 'drizzle-orm';
import { publish } from '../bus.ts';
import type { Database, Queryable } from '../db/client.ts';
import { linkSuggestions } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { findPageByTitle, getPage } from '../pages/pages.ts';

/** エージェントが見つけた、つながりの提案。人が足すまでは、どの一覧にも影響しない。 */

export async function suggestLink(
  db: Database,
  project: ProjectSummary,
  runId: string,
  input: { page: string; relation: string; target: string },
): Promise<{ text: string; isNew: boolean }> {
  const refuse = (text: string) => ({ text, isNew: false });
  const page = await findPageByTitle(db, project, input.page);
  if (!page) return refuse(`「${input.page}」というページはありません。`);
  const relation = input.relation.trim();
  const target = pageTitleSchema.safeParse(input.target);
  if (!isRelationName(relation) || !target.success || target.data.startsWith('/')) {
    return refuse('関係名か、つなぐ先の名前に、使えない文字があります。');
  }
  const targetKey = pageKey(target.data);
  const isAgentType =
    TYPE_RELATIONS.includes(pageKey(relation)) &&
    AGENT_TYPES.some((name) => pageKey(name) === targetKey);
  if (isAgentType) return refuse('エージェントにする提案はできません。');
  if (targetKey === pageKey(page.title)) return refuse('同じページどうしは、つなげません。');

  const { rows } = await db.execute<{ is_linked: boolean }>(sql`
    select exists (
      select 1 from links where source_id = ${page.id} and target_key = ${targetKey}
        and relation_key = ${pageKey(relation)}
    ) as is_linked
  `);
  if (rows[0]?.is_linked) return refuse('そのつながりは、もう書かれています。');
  const [created] = await db
    .insert(linkSuggestions)
    .values({
      pageId: page.id,
      runId,
      relationKey: pageKey(relation),
      relationName: relation,
      targetKey,
      targetTitle: target.data,
    })
    .onConflictDoNothing()
    .returning({ id: linkSuggestions.id });
  if (!created) return refuse('そのつながりは、前に提案しています。');
  await publish(db, { type: 'replies', pageId: page.id });
  return {
    text: `「${page.title}」に提案しました。人が確かめてから、本文に足されます。`,
    isNew: true,
  };
}

/** まだ決めていない提案。提案のあとに人が自分で書いたものは、出さない。 */
export async function listSuggestions(
  db: Queryable,
  project: ProjectSummary,
  pageId: string,
): Promise<LinkSuggestion[]> {
  await getPage(db, project, pageId);
  return db
    .select({
      id: linkSuggestions.id,
      relation: linkSuggestions.relationName,
      target: linkSuggestions.targetTitle,
    })
    .from(linkSuggestions)
    .where(
      and(
        eq(linkSuggestions.pageId, pageId),
        eq(linkSuggestions.status, 'open'),
        sql`not exists (
          select 1 from links l where l.source_id = ${linkSuggestions.pageId}
            and l.relation_key = ${linkSuggestions.relationKey}
            and l.target_key = ${linkSuggestions.targetKey}
        )`,
      ),
    )
    .orderBy(asc(linkSuggestions.createdAt), asc(linkSuggestions.id));
}

/** 足すか、断るか。本文に足すのは画面の側で、その人の編集として行う。 */
export async function decideSuggestion(
  db: Queryable,
  project: ProjectSummary,
  userId: string,
  pageId: string,
  suggestionId: string,
  accept: boolean,
): Promise<void> {
  await getPage(db, project, pageId);
  const [decided] = await db
    .update(linkSuggestions)
    .set({ status: accept ? 'accepted' : 'declined', decidedBy: userId })
    .where(
      and(
        eq(linkSuggestions.id, suggestionId),
        eq(linkSuggestions.pageId, pageId),
        // 2人が同時に「足す」を押しても、足すのは1人だけにする。
        eq(linkSuggestions.status, 'open'),
      ),
    )
    .returning({ id: linkSuggestions.id });
  if (!decided)
    throw new AppError('not_found', 'この提案は、ほかの人がもう決めたか、取り消されています');
  await publish(db, { type: 'replies', pageId });
}
