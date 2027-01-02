import type { ProjectSummary } from '@brainoid/notes-contract';
import { ApiError } from '@brainoid/shared-web/api.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link, Navigate, useLocation, useParams } from 'react-router';
import { api } from '../api.ts';
import { isPreview, projectPath } from '../links.ts';
import { PublicPlace } from './public-place.tsx';

export const useProject = (slug: string) =>
  useQuery({ queryKey: ['projects', slug], queryFn: () => api.getProject(slug) });

/** URLのプロジェクトを読み込み、開けたときだけ中身を出す。 */
export function InProject({ children }: { children: (project: ProjectSummary) => ReactNode }) {
  const { slug = '' } = useParams();
  const { pathname, search, hash, state } = useLocation();
  const project = useProject(slug);
  const current = project.data?.slug;
  if (current && current !== slug) {
    // 前のURLの名前で開いた。続きはそのままに、今の名前のURLへ移る。
    const rest = pathname.slice(projectPath(slug).length);
    const to = { pathname: projectPath(current) + rest, search, hash };
    return <Navigate to={to} state={state} replace />;
  }
  if (project.data) {
    const usual = children(project.data);
    if (!isPreview(search)) return usual;
    return (
      <PublicPlace
        frame={(shown) => (
          <>
            <p className="notice calm">
              参加していない人に表示される画面です。<Link to={pathname}>通常の画面に戻る</Link>
            </p>
            {shown}
          </>
        )}
      >
        {usual}
      </PublicPlace>
    );
  }
  if (!project.error) return null;
  const missing = project.error instanceof ApiError && project.error.code === 'not_found';
  const notice = (
    <>
      <title>Brainoid Notes</title>
      <Notice error={project.error} {...(missing ? {} : { onRetry: () => project.refetch() })} />
      <Link to="/">プロジェクトの一覧へ戻る</Link>
    </>
  );
  // 参加していなくても、一般公開しているものは読める。
  return missing ? <PublicPlace>{notice}</PublicPlace> : notice;
}
