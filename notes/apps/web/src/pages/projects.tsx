import type { ProjectSummary } from '@brainoid/contract';
import { formatDate } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../api.ts';
import { serverHasFiles } from '../images/available.ts';
import { FILES_PATH, projectPath, SAVE_PATH } from '../links.ts';
import { StorageBar } from './files.tsx';

/** 使っているプロジェクト。削除したものと、プロジェクトによらない使い方も、下に置く。 */
export function ProjectsPage() {
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.listProjects });
  const active = projects.data?.filter((project) => !project.purgeAt);

  return (
    <>
      <title>プロジェクト | Brainoid Notes</title>
      <h1>プロジェクト</h1>
      <Notice error={projects.error} onRetry={() => projects.refetch()} />
      {active && (
        <ul className="lines">
          {active.map((project) => (
            <li key={project.id}>
              <Link className="line" to={projectPath(project.slug)}>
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
      <DeletedProjects />
      <section>
        <h2>Web記事の保存</h2>
        <p>
          スマホの共有ボタンや、パソコンのブックマークから、読んでいるページをノートにできます。
          <Link to={SAVE_PATH}>使い始める方法</Link>
        </p>
      </section>
      {serverHasFiles() && (
        <section>
          <h2>画像と録音の容量</h2>
          <StorageBar />
          <p>
            <Link to={FILES_PATH}>入れた画像と録音を見る</Link>
          </p>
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
      navigate(projectPath(project.slug));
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
          placeholder={isFirst ? '最初のプロジェクト' : '新しいプロジェクト'}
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

/** 削除したプロジェクトを、完全に消える前なら元に戻せる。所有者にだけ見える。 */
function DeletedProjects() {
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.listProjects });
  const [restored, setRestored] = useState<string | null>(null);
  const deleted = projects.data?.filter((project) => project.purgeAt) ?? [];
  if (!deleted.length && !restored) return null;
  return (
    <section>
      <h2>削除したプロジェクト</h2>
      <p role="status">{restored && `「${restored}」を元に戻しました`}</p>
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
  onRestored(name: string): void;
}

function DeletedLine({ project, onRestored }: DeletedLineProps) {
  const queries = useQueryClient();
  const restore = useMutation({
    mutationFn: () => api.restoreProject(project.slug),
    onSuccess: (restored) => {
      onRestored(restored.name);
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
