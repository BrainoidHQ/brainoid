import type { PageKind, ProjectSummary, SearchPage } from '@brainoid/contract';
import { sql } from 'drizzle-orm';
import type { Database } from '../db/client.ts';
import { foldText, gramsToFind, makeSnippet, searchTerms } from './folding.ts';
import { contains } from './pages.ts';

const RESULTS = 50;

type Row = {
  id: string;
  title: string;
  kind: PageKind;
  body: string;
  updated_at: Date;
  is_provisional: boolean;
};

/**
 * すべての言葉を含むページ。タイトルに近いものから、次に新しいものから並べる。
 * 2文字の索引で候補を絞り、本当に含むかを本文で確かめる。
 */
export async function searchPages(
  db: Database,
  project: ProjectSummary,
  query: string,
  skip: number,
): Promise<SearchPage> {
  const terms = searchTerms(query);
  if (!terms.length) return { results: [], next: null };
  const grams = [...new Set(terms.flatMap((term) => gramsToFind(project.id, term)))];
  const whole = foldText(query).trim();
  const contained = sql.join(
    terms.map((term) => sql`s.folded like ${contains(term)}`),
    sql` and `,
  );
  const inTitle = sql.join(
    terms.map((term) => sql`p.title_key like ${contains(term)}`),
    sql` and `,
  );
  const { rows } = await db.execute<Row>(sql`
    select p.id, p.title, p.kind, s.body, p.updated_at,
      p.provisional_run_id is not null as is_provisional
    from page_search s
    join pages p on p.id = s.page_id
    where s.grams @> array[${sql.join(grams, sql`, `)}]::int[] and ${contained}
      and p.project_id = ${project.id} and p.deleted_at is null
    order by
      p.provisional_run_id is not null, p.title_key = ${whole} desc, starts_with(p.title_key, ${whole}) desc, (${inTitle}) desc,
      p.updated_at desc, p.id
    limit ${RESULTS + 1} offset ${skip}
  `);
  return {
    results: rows.slice(0, RESULTS).map((row) => ({
      id: row.id,
      title: row.title,
      kind: row.kind,
      snippet: makeSnippet(row.body, terms),
      updatedAt: new Date(row.updated_at).toISOString(),
      isProvisional: row.is_provisional,
    })),
    next: rows.length > RESULTS ? skip + RESULTS : null,
  };
}
