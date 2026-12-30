import type { PageSummary, ProjectSummary } from '@brainoid/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../api.ts';
import { pagePath, projectPath, provisionalPath } from '../links.ts';
import { Notice } from '../parts/notice.tsx';
import { PageLines } from '../parts/page-lines.tsx';
import { InProject } from './in-project.tsx';

export function ProvisionalRoute() {
  return <InProject>{(project) => <ProvisionalList project={project} />}</InProject>;
}

/** エージェントが書いて、まだだれも手を付けていないページ。 */
function ProvisionalList({ project }: { project: ProjectSummary }) {
  const { slug } = project;
  const list = useQuery({
    queryKey: ['projects', slug, 'provisional'],
    queryFn: () => api.listProvisional(slug),
    staleTime: 0,
  });
  return (
    <>
      <title>{`仮のページ | ${project.name}`}</title>
      <nav className="bar">
        <Link to={projectPath(slug)}>{project.name}</Link>
      </nav>
      <h1>仮のページ</h1>
      <Notice error={list.error} onRetry={() => list.refetch()} />
      {list.data && (
        <>
          <p className="empty">
            {list.data.length
              ? 'エージェントが書いて、まだだれも手を付けていないページです。編集するか、ほかのページからリンクすると、通常のページになります。'
              : '仮のページは、もうありません。'}
          </p>
          <PageLines slug={slug} pages={list.data.map(withoutMark)} />
        </>
      )}
    </>
  );
}

/** すべてが仮なので、1つずつに印は付けない。 */
const withoutMark = (page: PageSummary) => ({ ...page, isProvisional: false });

interface ProvisionalProps {
  slug: string;
  page: PageSummary;
  onKept(page: PageSummary): void;
}

/** 仮のページの、本文の上に出る知らせ。 */
export function Provisional({ slug, page, onKept }: ProvisionalProps) {
  // 書き始めて通常のページになっても、知らせの場所は残す。消すと、書いている行が上に動く。
  const [wasProvisional] = useState(page.isProvisional);
  return wasProvisional || page.isProvisional ? (
    <ProvisionalNotice slug={slug} page={page} onKept={onKept} />
  ) : null;
}

function ProvisionalNotice({ slug, page, onKept }: ProvisionalProps) {
  const navigate = useNavigate();
  const queries = useQueryClient();
  const refresh = () => queries.invalidateQueries({ queryKey: ['projects', slug] });
  const origin = useQuery({
    queryKey: ['projects', slug, 'origin', page.id],
    queryFn: () => api.getOrigin(slug, page.id),
    enabled: page.isProvisional,
  });
  const keep = useMutation({
    mutationFn: () => api.keepPage(slug, page.id),
    onSuccess: async (kept) => {
      onKept(kept);
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deletePage(slug, page.id),
    onSuccess: async () => {
      navigate(provisionalPath(slug));
      queries.removeQueries({ queryKey: ['projects', slug, 'page'] });
      await refresh();
    },
  });
  // 文字やボタンが減っても、下の本文を動かさない。
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    if (page.isProvisional) setHeight(box.current?.offsetHeight ?? 0);
  });
  if (!page.isProvisional) {
    return (
      <p className="notice calm" role="status" style={{ minHeight: height }}>
        通常のページになりました
      </p>
    );
  }
  const agent = origin.data?.agent;
  return (
    <>
      <div ref={box} className="notice calm">
        <span>
          {agent ? (
            <>
              <Link to={pagePath(slug, agent)}>{agent}</Link>が書いた、仮のページです
            </>
          ) : (
            'エージェントが書いた、仮のページです'
          )}
        </span>
        <span className="pair">
          <button type="button" disabled={keep.isPending} onClick={() => keep.mutate()}>
            残す
          </button>
          <button type="button" disabled={remove.isPending} onClick={() => remove.mutate()}>
            削除
          </button>
        </span>
      </div>
      <Notice error={keep.error ?? remove.error} />
    </>
  );
}
