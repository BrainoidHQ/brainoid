import { type NoteFacts, noteKey, TYPE_NAME } from '@brainoid/notes-contract';
import { renameLinks } from '@brainoid/notes-document';
import type { Queryable } from '@brainoid/shared-server';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { noteTidying, tidiedFields } from '../schema.ts';

/**
 * ノートを自動で整えるための記録。AIが入れた値と、人が決めた欄と、次に整える時刻を持つ。
 *
 * 人が直したか消した欄は「人が決めた欄」になり、空のままでもAIは触らない。
 * AIへの頼み方ではなく、ここに残した記録で守る（入れるのは、notes/tidied.ts）。
 */

export const TYPE_KEY = noteKey(TYPE_NAME);

export type TidiedRow = typeof tidiedFields.$inferSelect;

export const readTidiedRows = (db: Queryable, noteId: string): Promise<TidiedRow[]> =>
  db.select().from(tidiedFields).where(eq(tidiedFields.noteId, noteId));

/** 欄にいまある値。型の欄なら、型の名前。 */
export function valuesIn({ type, properties }: NoteFacts, nameKey: string): readonly string[] {
  if (nameKey === TYPE_KEY) return type === null ? [] : [type];
  return properties.find(({ name }) => noteKey(name) === nameKey)?.values ?? [];
}

/**
 * AIが入れた値がなくなっていたら、人が直したか消したということ。その欄を、人が決めた欄にする。
 * AIが自分で入れ替えるときは、本文と記録を同時に変えるので、ここには当てはまらない。
 */
export async function protectTouched(
  tx: Queryable,
  noteId: string,
  facts: NoteFacts,
  /** 人が空にした欄。だれが入れた値だったかは問わない。 */
  erased: readonly string[] = [],
): Promise<void> {
  for (const row of await readTidiedRows(tx, noteId)) {
    const current = valuesIn(facts, row.nameKey);
    const values = row.values.filter(({ value }) => current.includes(value));
    if (values.length === row.values.length) continue;
    await tx.update(tidiedFields).set({ values, isDecided: true }).where(isField(noteId, row));
  }
  for (const nameKey of erased) {
    await tx
      .insert(tidiedFields)
      .values({ noteId, nameKey, name: nameKey, isDecided: true })
      .onConflictDoUpdate({
        target: [tidiedFields.noteId, tidiedFields.nameKey],
        set: { isDecided: true },
      });
  }
}

const isField = (noteId: string, { nameKey }: Pick<TidiedRow, 'nameKey'>) =>
  and(eq(tidiedFields.noteId, noteId), eq(tidiedFields.nameKey, nameKey));

/** 改名したノートへのリンクを書き換えたときに、記録も同じように直す。人が直したのと取り違えないように。 */
export async function renameTidied(
  tx: Queryable,
  noteId: string,
  oldKey: string,
  newTitle: string,
): Promise<void> {
  const rows = await readTidiedRows(tx, noteId);
  const renamed = rows.map((row) => {
    const isType = row.nameKey === TYPE_KEY;
    const rename = (value: string) =>
      isType
        ? noteKey(value) === oldKey
          ? newTitle
          : value
        : renameLinks(value, oldKey, newTitle);
    return {
      ...row,
      ...(!isType && row.nameKey === oldKey ? { name: newTitle, nameKey: noteKey(newTitle) } : {}),
      values: row.values.map(({ value, quote }) => ({ value: rename(value), quote })),
    };
  });
  if (JSON.stringify(renamed) === JSON.stringify(rows)) return;
  // 新しい名前の欄がもうあれば、値は1つの欄に集まる。だれが入れたか分けられないので、人が決めた欄にする。
  const merged = new Map<string, TidiedRow>();
  for (const row of renamed) {
    const other = merged.get(row.nameKey);
    merged.set(
      row.nameKey,
      other ? { ...other, values: [...other.values, ...row.values], isDecided: true } : row,
    );
  }
  const names = rows.map(({ nameKey }) => nameKey);
  await tx
    .delete(tidiedFields)
    .where(and(eq(tidiedFields.noteId, noteId), inArray(tidiedFields.nameKey, names)));
  await tx.insert(tidiedFields).values([...merged.values()]);
}

// ---- いつ整えるか ----

/** 手が止まってから、整えるまで。 */
const WAIT = sql`interval '2 minutes'`;
/** 同じノートを、もう一度整えるまで。 */
const INTERVAL = sql`interval '1 hour'`;

/** 人が書いたときに呼ぶ。自動で整えるプロジェクトのノートなら、手が止まったころに整える。 */
export async function scheduleTidying(tx: Queryable, noteId: string): Promise<void> {
  await tx.execute(sql`
    insert into note_tidying as planned (note_id, due_at)
    select note.id, now() + ${WAIT} from notes note
    join projects project on project.id = note.project_id and project.tidy_by is not null
    where note.id = ${noteId} and note.kind = 'note'
    on conflict (note_id) do update
      set due_at = greatest(now() + ${WAIT}, planned.tidied_at + ${INTERVAL})
      where not planned.is_stopped
  `);
}

/** 元に戻したノートは、そのあとは自動では整えない。 */
export async function stopTidying(tx: Queryable, noteId: string): Promise<void> {
  const stopped = { dueAt: null, isStopped: true };
  await tx
    .insert(noteTidying)
    .values({ noteId, ...stopped })
    .onConflictDoUpdate({ target: noteTidying.noteId, set: stopped });
}
