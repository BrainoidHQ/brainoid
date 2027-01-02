import type { ProjectSummary, Task, TaskList, TickTask } from '@brainoid/notes-contract';
import type { Database } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import { type SQL, sql } from 'drizzle-orm';
import { noteNotFound } from '../projects/missing.ts';
import { editHeld } from './edit.ts';
import { indexNote } from './indexing.ts';
import { $tickLine } from './task-lines.ts';

/**
 * やることの一覧。書いた行が本物で、ここに並ぶのは写し（task-lines.ts）。
 * 印は、いつも元の行に付ける。
 */

const SHOWN_MAX = 1_000;

export interface TaskQuery {
  /** この日付のものだけ。 */
  on?: string | undefined;
  /** この日付までの、過ぎたものも含めたもの。 */
  until?: string | undefined;
  /** 一覧を下に出しているノート。本文に見えている行は、重ねて出さない。 */
  from?: string | undefined;
  /** ほかの人にだけ頼んであるものも出す。 */
  isAll: boolean;
}

export async function listTasks(
  db: Database,
  project: ProjectSummary,
  userId: string,
  query: TaskQuery,
): Promise<TaskList> {
  const found = findOpen(project, userId, query);
  type Row = {
    note_id: string;
    title: string;
    position: number;
    mark: string;
    text: string;
    day: string | null;
  };
  const [{ rows }, counts] = await Promise.all([
    db.execute<Row>(sql`
      select note_id, title, position, mark, text, day::text as day from (${found}) task
      where ${query.isAll} or not is_others
      order by task.day nulls last, updated_at desc, note_id, position
      limit ${SHOWN_MAX}
    `),
    db.execute<{ total: string; others: string }>(sql`
      select count(*) as total, count(*) filter (where is_others) as others from (${found}) task
    `),
  ]);
  const all = Number(counts.rows[0]?.total ?? 0);
  const others = query.isAll ? 0 : Number(counts.rows[0]?.others ?? 0);
  return { tasks: rows.map(toTask), total: all - others, others };

  function toTask({ note_id: noteId, title: noteTitle, ...rest }: Row): Task {
    return { noteId, noteTitle, ...rest };
  }
}

/**
 * 集める行。エージェントが書いた仮のノートは、人が使うと決めるまで集めない。
 * エージェントとクラスのノートのチェックリストは、指示や見本なので集めない。
 */
function findOpen(project: ProjectSummary, userId: string, { on, until, from }: TaskQuery): SQL {
  // 日付のノートでは、そのノートの行をすべて除く。「やること」では、日付順に見たいので、日付のない行だけを除く。
  const isShown = sql`t.note_id = ${from ?? null}::uuid`;
  const days = on
    ? sql`t.day = ${on}::date and ${isShown} is not true`
    : until
      ? sql`t.day <= ${until}::date and ${isShown} is not true`
      : sql`(t.day is not null or ${isShown} is not true)`;
  // 前に使っていた名前で書いてあっても、同じ人に頼んである。もう参加していない人の名前は、ただの文字とみなす。
  const asked = (who: SQL) => sql`exists (
    select 1 from usernames name
    join project_members member on member.user_id = name.user_id
    where member.project_id = ${project.id} and name.name_key = any(t.mentions) and ${who}
  )`;
  return sql`
    select t.note_id, t.position, t.mark, t.text, t.day, p.title, p.updated_at,
      (${asked(sql`true`)} and not ${asked(sql`name.user_id = ${userId}`)}) as is_others
    from note_tasks t
    join notes p on p.id = t.note_id and p.deleted_at is null
      and p.kind = 'note' and not p.is_provisional
    where t.project_id = ${project.id} and ${days}
  `;
}

/** 元の行に、押した人の編集として、済んだ印を付けるか、外す。 */
export async function tickTask(
  db: Database,
  project: ProjectSummary,
  userId: string,
  { noteId, mark, isDone }: TickTask,
): Promise<void> {
  await db.transaction(async (tx) => {
    const { rows } = await tx.execute(sql`
      select 1 from notes
      where id = ${noteId} and project_id = ${project.id} and deleted_at is null
    `);
    if (!rows.length) throw noteNotFound();
    let isFound = false;
    await editHeld(tx, noteId, userId, () => {
      isFound = $tickLine(mark, isDone);
    });
    // ここで止めれば、何も書かれていないノートに、空の本文ができることもない。
    if (!isFound) {
      throw new AppError(
        'not_found',
        'この項目は、別の画面で変更または削除されました。元のノートで確認してください',
      );
    }
  });
  await indexNote(db, noteId);
}
