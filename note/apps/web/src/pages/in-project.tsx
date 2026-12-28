import type { ProjectSummary } from '@brainoid/contract';
import { useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ApiError, api } from '../api.ts';
import { projectPath } from '../links.ts';
import { Notice } from '../parts/notice.tsx';

/** URLのプロジェクトを読み込み、開けたときだけ中身を出す。 */
export function InProject({ children }: { children: (project: ProjectSummary) => ReactNode }) {
  const { slug = '' } = useParams();
  useSearchShortcut(slug);
  const project = useQuery({
    queryKey: ['projects', slug],
    queryFn: () => api.getProject(slug),
  });
  if (project.data) return children(project.data);
  if (!project.error) return null;
  const missing = project.error instanceof ApiError && project.error.code === 'not_found';
  return (
    <>
      <title>Brainoid Note</title>
      <Notice error={project.error} {...(missing ? {} : { onRetry: () => project.refetch() })} />
      <Link to="/">プロジェクトの一覧へ戻る</Link>
    </>
  );
}

const IS_APPLE = /Mac|iPhone|iPad/.test(navigator.platform);

/** どのページからでも、Ctrl+K（MacはCmd+K）で、書く・探すの行へ移る。 */
function useSearchShortcut(slug: string): void {
  const navigate = useNavigate();
  useEffect(() => {
    const go = (event: KeyboardEvent) => {
      const isShortcut = IS_APPLE ? event.metaKey : event.ctrlKey;
      if (!isShortcut || event.key.toLowerCase() !== 'k' || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const field = document.querySelector<HTMLInputElement>('.first-line input');
      if (field) field.select();
      else navigate(projectPath(slug));
    };
    document.addEventListener('keydown', go);
    return () => document.removeEventListener('keydown', go);
  }, [slug, navigate]);
}
