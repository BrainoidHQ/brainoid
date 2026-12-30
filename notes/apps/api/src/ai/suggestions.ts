import {
  isTypeRelation,
  type LinkSuggestion,
  type ProjectSummary,
  pageKey,
  pageTitleSchema,
} from '@brainoid/contract';
import { toName } from '@brainoid/document';
import { and, asc, eq, sql } from 'drizzle-orm';
import { publish } from '../bus.ts';
import type { Database, Queryable } from '../db/client.ts';
import { linkSuggestions } from '../db/schema.ts';
import { AppError } from '../http/errors.ts';
import { TYPE_NAME } from '../pages/indexing.ts';
import { findPageByTitle, getPage, TYPES } from '../pages/pages.ts';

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
  const isType = isTypeRelation(input.relation);
  const relation = isType ? TYPE_NAME : toName(input.relation);
  const target = pageTitleSchema.safeParse(input.target);
  if (relation === null || !target.success || target.data.startsWith('/')) {
    return refuse('関係名か、つなぐ先の名前に、使えない文字があります。');
  }
  const targetKey = pageKey(target.data);
  if (targetKey === pageKey(page.title)) return refuse('同じページどうしは、つなげません。');

  const { rows } = await db.execute<{ is_linked: boolean; is_typed: boolean }>(sql`
    select
      exists (
        select 1 from links where source_id = ${page.id} and target_key = ${targetKey}
          and relation_key = ${pageKey(relation)}
      ) as is_linked,
      exists (
        select 1 from links where source_id = ${page.id} and relation_key in ${TYPES}
      ) as is_typed
  `);
  if (rows[0]?.is_linked) return refuse('そのつながりは、もう書かれています。');
  if (isType && rows[0]?.is_typed) return refuse('このページには、もう型があります。');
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
    text: `「${page.title}」に提案しました。人が確かめてから、足されます。`,
    isNew: true,
  };
}

/** まだ決めていない提案。提案のあとに人が自分で書いたものと、型を決めたページの型は、出さない。 */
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
          select 1 from links l where l.source_id = ${linkSuggestions.pageId} and (
            (l.relation_key = ${linkSuggestions.relationKey}
              and l.target_key = ${linkSuggestions.targetKey})
            or (l.relation_key in ${TYPES} and ${linkSuggestions.relationKey} in ${TYPES})
          )
        )`,
      ),
    )
    .orderBy(asc(linkSuggestions.createdAt), asc(linkSuggestions.id));
}

/** 足すか、断るか。欄に足すのは画面の側で、その人の編集として行う。 */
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
