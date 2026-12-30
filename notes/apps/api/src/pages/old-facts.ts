import type { PageKind } from '@brainoid/contract';
import { formatFacts, readAgent, takeFacts, withoutTaken } from '@brainoid/document';
import { $lines, editDocument, readDocument } from '@brainoid/document/server';
import { and, eq } from 'drizzle-orm';
import type { Queryable } from '../db/client.ts';
import { agents, pages } from '../db/schema.ts';
import { appendUpdate, loadDocument } from './content.ts';

/**
 * 型やプロパティを、本文に「著者:: [[宮沢賢治]]」と書いていたころのページを、いまの欄に移す。
 * 1ページにつき1回だけ、最初に反映するときに行う。ページの行を押さえてから呼ぶこと。
 *
 * 動いているエージェントは、止めない。中身は同じで置き場所だけが変わるので、
 * 承認した指示も、移したあとの形に直す。承認のあとに変わっていたものは、そのまま承認を待つ。
 */
export async function moveOldFacts(
  tx: Queryable,
  page: { id: string; kind: PageKind; lastSeq: number },
): Promise<void> {
  await tx.update(pages).set({ hasOldFacts: false }).where(eq(pages.id, page.id));
  if (page.lastSeq === 0) return;
  const { document } = await loadDocument(tx, page.id);
  const state = document.encode();
  const before = document.facts();
  document.destroy();

  const lines = readDocument(state);
  const found = takeFacts(lines, before, page.kind);
  const update = editDocument(
    state,
    () => {
      for (const [index, line] of $lines().entries()) if (found.taken.has(index)) line.remove();
    },
    (facts) => facts.merge(found.facts),
  );
  if (!update) return;
  await appendUpdate(tx, page.id, update, null);
  await tx
    .update(agents)
    .set({ approvedText: readAgent(found.facts, withoutTaken(lines, found)).text })
    .where(and(eq(agents.pageId, page.id), eq(agents.approvedText, formatFacts(before, lines))));
}
