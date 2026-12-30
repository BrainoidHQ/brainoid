import type { ProjectSummary } from '@brainoid/contract';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../api.ts';
import { pagePath, projectPath } from '../links.ts';
import { formatTime } from '../parts/format.ts';
import { Notice } from '../parts/notice.tsx';
import { FactList } from '../parts/value-text.tsx';
import { InProject } from './in-project.tsx';

export function HistoryRoute() {
  return <InProject>{(project) => <History project={project} />}</InProject>;
}

function History({ project: { slug, name } }: { project: ProjectSummary }) {
  const { pageId = '' } = useParams();
  const navigate = useNavigate();
  const [chosen, setChosen] = useState<string | null>(null);
  const queryKey = ['projects', slug, 'versions', pageId];
  const page = useQuery({
    queryKey: ['projects', slug, 'page-by-id', pageId],
    queryFn: () => api.getPage(slug, pageId),
    staleTime: 0,
  });
  const versions = useQuery({
    queryKey,
    queryFn: () => api.listVersions(slug, pageId),
    staleTime: 0,
  });
  const versionId = chosen ?? versions.data?.[0]?.id;
  const version = useQuery({
    queryKey: [...queryKey, versionId],
    queryFn: () => api.getVersion(slug, pageId, versionId ?? ''),
    enabled: Boolean(versionId),
  });
  const restore = useMutation({
    mutationFn: () => api.restoreVersion(slug, pageId, versionId ?? ''),
    onSuccess: () => navigate(pagePath(slug, page.data?.title ?? '')),
  });
  if (!page.data) return <Notice error={page.error} />;
  const isLatest = versionId === versions.data?.[0]?.id;

  return (
    <>
      <title>{`「${page.data.title}」の履歴 | ${name}`}</title>
      <nav className="bar">
        <Link to={projectPath(slug)}>{name}</Link>
      </nav>
      <h1>
        <Link to={pagePath(slug, page.data.title)}>{page.data.title}</Link>の履歴
      </h1>
      <Notice error={versions.error ?? version.error ?? restore.error} />
      {versions.data?.length === 0 && <p>まだ何も書かれていません。</p>}
      <div className="history">
        <ul className="versions">
          {versions.data?.map((each, order) => (
            <li key={each.id}>
              <button
                type="button"
                aria-pressed={each.id === versionId}
                onClick={() => setChosen(each.id)}
              >
                {order === 0 ? '今の本文' : formatTime(each.savedAt)}
                <small>{each.names.join('、') || '自動の書き換え'}</small>
              </button>
            </li>
          ))}
        </ul>
        {version.data && (
          <section aria-label="この版の本文">
            {!isLatest && (
              <button type="button" disabled={restore.isPending} onClick={() => restore.mutate()}>
                この版に戻す
              </button>
            )}
            <FactList slug={slug} facts={version.data.facts} />
            <pre>{version.data.markdown}</pre>
          </section>
        )}
      </div>
    </>
  );
}
