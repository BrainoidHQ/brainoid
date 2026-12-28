import type { ProjectSummary } from '@brainoid/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api.ts';
import { useMe } from '../app.tsx';
import { useSession } from '../auth.tsx';
import { projectPath } from '../links.ts';
import { formatDate } from '../parts/format.ts';
import { Notice } from '../parts/notice.tsx';

export function AccountPage() {
  const me = useMe();
  const { signOut } = useSession();
  const queries = useQueryClient();
  const save = useMutation({
    mutationFn: api.changeUsername,
    onSuccess: async (updated) => {
      queries.setQueriesData({ queryKey: ['session'] }, updated);
      await queries.invalidateQueries({ queryKey: ['projects'] });
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save.mutate(String(new FormData(event.currentTarget).get('username')));
  }

  return (
    <>
      <title>アカウント | Brainoid Note</title>
      <h1>アカウント</h1>
      <p>
        {me.displayName}
        <small>{me.email}</small>
      </p>
      <section>
        <h2>ユーザー名</h2>
        <p>
          ほかの人と重ならない名前を、自分で決められます。本文でCtrl+iを押すと、
          <code>[[{me.username}.icon]]</code>
          が入り、自分のアイコンになります。
        </p>
        <form className="fields" onSubmit={submit}>
          <label>
            ユーザー名
            <input
              name="username"
              defaultValue={me.username}
              maxLength={30}
              required
              autoComplete="off"
              spellCheck={false}
              aria-describedby="username-help"
            />
            <small id="username-help">変えても、前の名前で書いたアイコンはそのまま出ます。</small>
          </label>
          <Notice error={save.error} />
          <button type="submit" disabled={save.isPending}>
            変更を保存
          </button>
          <span role="status">{save.isSuccess && '保存しました'}</span>
        </form>
      </section>
      <DeletedProjects />
      <section className="leaving">
        <button type="button" className="quiet" onClick={signOut}>
          ログアウト
        </button>
      </section>
    </>
  );
}

/** 削除したプロジェクトを、完全に消える前なら元に戻せる。所有者にだけ見える。 */
function DeletedProjects() {
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.listProjects });
  const [restored, setRestored] = useState<ProjectSummary | null>(null);
  const deleted = projects.data?.filter((project) => project.purgeAt) ?? [];
  if (!deleted.length && !restored) return null;
  return (
    <section>
      <h2>削除したプロジェクト</h2>
      <p role="status">
        {restored && (
          <>
            <Link to={projectPath(restored.slug)}>{restored.name}</Link>を元に戻しました
          </>
        )}
      </p>
      <ul className="lines">
        {deleted.map((project) => (
          <DeletedLine key={project.id} project={project} onRestored={setRestored} />
        ))}
      </ul>
    </section>
  );
}

interface DeletedLineProps {
  project: ProjectSummary;
  onRestored(project: ProjectSummary): void;
}

function DeletedLine({ project, onRestored }: DeletedLineProps) {
  const queries = useQueryClient();
  const restore = useMutation({
    mutationFn: () => api.restoreProject(project.slug),
    onSuccess: (restored) => {
      onRestored(restored);
      return queries.invalidateQueries({ queryKey: ['projects'] });
    },
  });
  return (
    <li>
      <div className="line">
        <span className="body">
          {project.name}
          <small>{formatDate(project.purgeAt ?? '')}に完全に消えます</small>
        </span>
        <button type="button" disabled={restore.isPending} onClick={() => restore.mutate()}>
          元に戻す
        </button>
      </div>
      <Notice error={restore.error} />
    </li>
  );
}
