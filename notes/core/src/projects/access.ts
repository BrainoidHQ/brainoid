import type { ProjectSummary, Role } from '@brainoid/notes-contract';
import type { Queryable } from '@brainoid/shared-server';
import { AppError } from '@brainoid/shared-server';
import { type SQL, sql } from 'drizzle-orm';
import { projectNotFound } from './missing.ts';

/**
 * 書き換えが済むまで、権限が変わらないように押さえておく。
 *
 * 権限は、呼ばれたときに一度確かめてある（getProject）。けれども、ほかの処理を待っている間に、
 * 外されることも、所有者でなくなることもある。書き換えと同じトランザクションで確かめ直して押さえれば、
 * 外したあとに、その人の書き換えが残ることはない。
 *
 * 押さえる順は、利用者、プロジェクト、参加、ノート。順をそろえないと、互いに待ち続ける。
 */

/** この人が、いまもこのプロジェクトに参加しているか。 */
export const heldByPerson = (userId: string, projectId: string | SQL) => sql`
  select member.role from users person
  join project_members member on member.user_id = person.id
  join projects project on project.id = member.project_id
  where person.id = ${userId} and person.disabled_at is null
    and project.id = ${projectId} and project.deleted_at is null
  for share of person, project, member`;

/**
 * AIがこの仕事を続けてよいか。頼んだ人が、いまも参加していること。
 * エージェントなら、承認した人が、いまも所有者であること。指示を確かめているだけなら、頼んだ人が所有者であること。
 * 自動で整えているなら、オンのままで、オンにした人が、いまも所有者であること。
 * 運営する人がAIを止めたら（account/core/src/guard/pauses.ts）、どの仕事も続けない。
 */
const standing = (runId: string | SQL) => sql`
  select run.project_id from agent_runs run
  join users asker on asker.id = run.user_id and asker.disabled_at is null
  join users approver on approver.id = coalesce(run.approved_by, run.payer_id)
    and approver.disabled_at is null
  join projects project on project.id = run.project_id
    and project.deleted_at is null and project.ai_enabled
  join project_members asking on asking.project_id = project.id and asking.user_id = asker.id
  join project_members approving
    on approving.project_id = project.id and approving.user_id = approver.id
  where run.id = ${runId} and (run.agent_id is null or approving.role = 'owner')
    and not exists (select 1 from pauses where what in ('ai', 'service'))
    and (run.purpose is distinct from 'tidy'
      or (approving.role = 'owner' and project.tidy_by = approver.id))`;
export const heldByRun = (runId: string) =>
  sql`${standing(runId)} for share of asker, approver, project, asking, approving`;
export const isStanding = (runId: string | SQL) => sql`exists (${standing(runId)})`;

/** いまの権限を入れて返す。もう参加していなければ「見つからない」になる。 */
export async function holdAccess<Project extends { id: string }>(
  tx: Queryable,
  project: Project,
  userId: string,
): Promise<Project & { role: Role }> {
  const { rows } = await tx.execute<{ role: Role }>(heldByPerson(userId, project.id));
  if (!rows[0]) throw projectNotFound();
  return { ...project, role: rows[0].role };
}

/** 権限を押さえてから、書き換える。 */
export const withAccess = <T>(
  db: Queryable,
  project: ProjectSummary,
  userId: string,
  change: (tx: Queryable, project: ProjectSummary) => Promise<T>,
): Promise<T> => db.transaction(async (tx) => change(tx, await holdAccess(tx, project, userId)));

/** AIが書き換える前に呼ぶ。 */
export async function holdRun(tx: Queryable, runId: string): Promise<void> {
  const { rows } = await tx.execute(heldByRun(runId));
  if (!rows.length) throw new AppError('not_found', 'この処理は、すでに終了しています');
}
