import { TYPE_RELATIONS } from '@brainoid/notes-contract';
import { readImage } from '@brainoid/notes-document';
import type { Queryable } from '@brainoid/shared-server';
import { inArray, sql } from 'drizzle-orm';

/**
 * ノートのカバー画像。欄に入れた画像のうち、クラスでいちばん上に決めたものを使い、なければ本文の最初の画像を使う。
 * クラスの欄の順を変えたら、そのクラスのどのノートにもすぐに効くように、写しにはせず、見せるときに選ぶ。
 */
export async function findCovers(
  db: Queryable,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const covers = new Map<string, string>();
  if (!ids.length) return covers;
  type Row = { id: string; image: string | null; values: string[] | null };
  const { rows } = await db.execute<Row>(sql`
    select p.id, p.image, own.values
    from notes p
    left join note_properties own on own.note_id = p.id
      and exists (select 1 from unnest(own.values) value where value like '![%')
    left join links typed on typed.source_id = p.id
      and ${inArray(sql`typed.relation_key`, [...TYPE_RELATIONS])}
    left join notes class on class.project_id = p.project_id and class.title_key = typed.target_key
      and class.kind = 'class' and class.deleted_at is null
    left join note_properties defined on defined.note_id = class.id
      and defined.name_key = own.name_key
    where ${inArray(sql`p.id`, [...ids])}
    order by defined.position nulls last, own.position
  `);
  for (const { id, values } of rows) {
    const url = values?.map((value) => readImage(value)?.url).find(Boolean);
    if (url && !covers.has(id)) covers.set(id, url);
  }
  for (const { id, image } of rows) {
    if (image && !covers.has(id)) covers.set(id, image);
  }
  return covers;
}
