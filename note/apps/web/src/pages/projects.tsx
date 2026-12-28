import type { ProjectSummary } from '@brainoid/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../api.ts';
import { formatDate } from '../parts/format.ts';
import { Notice } from '../parts/notice.tsx';

export function ProjectsPage() {
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.listProjects });
  const active = projects.data?.filter((project) => !project.purgeAt);
  const deleted = projects.data?.filter((project) => project.purgeAt) ?? [];

  return (
    <>
      <title>プロジェクト | Brainoid Note</title>
      <h1>プロジェクト</h1>
      <Notice error={projects.error} onRetry={() => projects.refetch()} />
      {active && (
        <ul className="lines">
          {active.map((project) => (
            <li key={project.id}>
              <Link className="line" to={`/${project.slug}`}>
                <span className="body">{project.name}</span>
                <span className="meta">{project.memberCount}人</span>
              </Link>
            </li>
          ))}
          <li>
            <NewProjectLine isFirst={active.length === 0} />
          </li>
        </ul>
      )}
      {deleted.length > 0 && (
        <section>
          <h2>削除したプロジェクト</h2>
          <ul className="lines">
            {deleted.map((project) => (
              <DeletedLine key={project.id} project={project} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** 一覧の次の空行。名前を書いてEnterを押せば、プロジェクトができる。 */
function NewProjectLine({ isFirst }: { isFirst: boolean }) {
  const navigate = useNavigate();
  const queries = useQueryClient();
  const create = useMutation({
    mutationFn: api.createProject,
    onSuccess: async (project) => {
      await queries.invalidateQueries({ queryKey: ['projects'] });
      navigate(`/${project.slug}`);
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get('name')).trim();
    if (name) create.mutate(name);
  }

  return (
    <form onSubmit={submit}>
      <div className="line">
        <input
          className="body"
          name="name"
          aria-label="新しいプロジェクトの名前"
          placeholder={
            isFirst ? '最初のプロジェクトの名前を書く' : '新しいプロジェクトの名前を書く'
          }
          maxLength={60}
          autoComplete="off"
          // biome-ignore lint/a11y/noAutofocus: 最初のプロジェクトを書く以外に、することがない画面
          autoFocus={isFirst}
        />
        <button type="submit" disabled={create.isPending}>
          作る
        </button>
      </div>
      <Notice error={create.error} />
    </form>
  );
}

function DeletedLine({ project }: { project: ProjectSummary }) {
  const queries = useQueryClient();
  const restore = useMutation({
    mutationFn: () => api.restoreProject(project.slug),
    onSuccess: () => queries.invalidateQueries({ queryKey: ['projects'] }),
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
