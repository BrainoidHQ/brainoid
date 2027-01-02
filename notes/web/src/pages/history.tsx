import type { NoteOrigin, ProjectSummary } from '@brainoid/notes-contract';
import { daysText } from '@brainoid/shared-contract';
import { PLUS_PATH } from '@brainoid/shared-web/links.ts';
import { formatDay, formatPastTime } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { getPlus } from '@brainoid/shared-web/plus.ts';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api } from '../api.ts';
import { notePath, projectPath } from '../links.ts';
import { FactList } from '../parts/value-text.tsx';
import { InProject } from './in-project.tsx';

export function HistoryRoute() {
  return <InProject>{(project) => <History project={project} />}</InProject>;
}

function History({ project: { slug, name, role } }: { project: ProjectSummary }) {
  const { noteId = '' } = useParams();
  const navigate = useNavigate();
  const [chosen, setChosen] = useState<string | null>(null);
  const queryKey = ['projects', slug, 'versions', noteId];
  const note = useQuery({
    queryKey: ['projects', slug, 'note-by-id', noteId],
    queryFn: () => api.getNote(slug, noteId),
    staleTime: 0,
  });
  const pages = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => api.listVersions(slug, noteId, pageParam),
    initialPageParam: null as number | null,
    getNextPageParam: ({ next }) => next,
    staleTime: 0,
  });
  const versions = pages.data?.pages.flatMap((page) => page.versions);
  const days = pages.data?.pages[0]?.days;
  const origin = useQuery({
    queryKey: ['projects', slug, 'origin', noteId],
    queryFn: () => api.getOrigin(slug, noteId),
  });
  const versionId = chosen ?? versions?.[0]?.id;
  const version = useQuery({
    queryKey: [...queryKey, versionId],
    queryFn: () => api.getVersion(slug, noteId, versionId ?? ''),
    enabled: Boolean(versionId),
  });
  const restore = useMutation({
    mutationFn: () => api.restoreVersion(slug, noteId, versionId ?? ''),
    onSuccess: () => navigate(notePath(slug, note.data?.title ?? '')),
  });
  if (!note.data) return <Notice error={note.error} />;
  const isLatest = versionId === versions?.[0]?.id;
  const plus = getPlus();

  return (
    <>
      <title>{`「${note.data.title}」の履歴 | ${name}`}</title>
      <nav className="bar">
        <Link to={projectPath(slug)}>{name}</Link>
      </nav>
      <h1>
        <Link to={notePath(slug, note.data.title)}>{note.data.title}</Link>の履歴
      </h1>
      {origin.data && <p className="aside">{describeOrigin(origin.data)}</p>}
      {days !== undefined && (
        <p className="aside">
          以前の版の保存期間は{daysText(days)}です。
          {plus && role === 'owner' && days < plus.historyDays && (
            <Link to={PLUS_PATH}>Brainoid Plusなら{daysText(plus.historyDays)}</Link>
          )}
        </p>
      )}
      <Notice error={pages.error ?? version.error ?? restore.error} />
      {versions?.length === 0 && <p>まだ何も書かれていません。</p>}
      <div className="history">
        <ul className="versions">
          {versions?.map((each, order) => (
            <li key={each.id}>
              <button
                type="button"
                aria-pressed={each.id === versionId}
                onClick={() => setChosen(each.id)}
              >
                {order === 0 ? '今の本文' : formatPastTime(each.savedAt)}
                <small>{each.names.join('、') || '自動の書き換え'}</small>
              </button>
            </li>
          ))}
          {pages.hasNextPage && (
            <li>
              <button
                type="button"
                disabled={pages.isFetchingNextPage}
                onClick={() => pages.fetchNextPage()}
              >
                以前の版も見る
              </button>
            </li>
          )}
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

function describeOrigin({ createdAt, ...origin }: NoteOrigin): string {
  const day = formatDay(createdAt);
  if (origin.by === 'import') return `${origin.name}が取り込みました（作成日：${day}）`;
  if (origin.by === 'person') return `${day}に、${origin.name}が作成しました`;
  return origin.name
    ? `${day}に、エージェントの「${origin.name}」が作成しました`
    : `${day}に、エージェントが作成しました`;
}
