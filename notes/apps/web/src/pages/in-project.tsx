import type { ProjectSummary } from '@brainoid/contract';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError, api } from '../api.ts';
import { Notice } from '../parts/notice.tsx';

export const useProject = (slug: string) =>
  useQuery({ queryKey: ['projects', slug], queryFn: () => api.getProject(slug) });

/** URLのプロジェクトを読み込み、開けたときだけ中身を出す。 */
export function InProject({ children }: { children: (project: ProjectSummary) => ReactNode }) {
  const { slug = '' } = useParams();
  const project = useProject(slug);
  if (project.data) return children(project.data);
  if (!project.error) return null;
  const missing = project.error instanceof ApiError && project.error.code === 'not_found';
  return (
    <>
      <title>Brainoid Notes</title>
      <Notice error={project.error} {...(missing ? {} : { onRetry: () => project.refetch() })} />
      <Link to="/">プロジェクトの一覧へ戻る</Link>
    </>
  );
}
