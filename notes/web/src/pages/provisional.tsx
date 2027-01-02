import type { NoteSummary, ProjectSummary } from '@brainoid/notes-contract';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../api.ts';
import { notePath, projectPath, provisionalPath } from '../links.ts';
import { NoteLines } from '../parts/note-lines.tsx';
import { InProject } from './in-project.tsx';

export function ProvisionalRoute() {
  return <InProject>{(project) => <ProvisionalList project={project} />}</InProject>;
}

/** エージェントが書いて、まだだれも手を付けていないノート。 */
function ProvisionalList({ project }: { project: ProjectSummary }) {
  const { slug } = project;
  const list = useQuery({
    queryKey: ['projects', slug, 'provisional'],
    queryFn: () => api.listProvisional(slug),
    staleTime: 0,
  });
  return (
    <>
      <title>{`仮のノート | ${project.name}`}</title>
      <nav className="bar">
        <Link to={projectPath(slug)}>{project.name}</Link>
      </nav>
      <h1>仮のノート</h1>
      <Notice error={list.error} onRetry={() => list.refetch()} />
      {list.data && (
        <>
          <p className="empty">
            {list.data.length
              ? 'エージェントが書いて、まだだれも編集していないノートです。編集するか、ほかのノートからリンクすると、通常のノートになります。'
              : '仮のノートはありません。'}
          </p>
          <NoteLines slug={slug} notes={list.data.map(withoutMark)} />
        </>
      )}
    </>
  );
}

/** すべてが仮なので、1つずつに印は付けない。 */
const withoutMark = (note: NoteSummary) => ({ ...note, isProvisional: false });

interface ProvisionalProps {
  slug: string;
  note: NoteSummary;
  onKept(note: NoteSummary): void;
}

/** 仮のノートの、本文の上に出る知らせ。 */
export function Provisional({ slug, note, onKept }: ProvisionalProps) {
  // 書き始めて通常のノートになっても、知らせの場所は残す。消すと、書いている行が上に動く。
  const [wasProvisional] = useState(note.isProvisional);
  return wasProvisional || note.isProvisional ? (
    <ProvisionalNotice slug={slug} note={note} onKept={onKept} />
  ) : null;
}

function ProvisionalNotice({ slug, note, onKept }: ProvisionalProps) {
  const navigate = useNavigate();
  const queries = useQueryClient();
  const refresh = () => queries.invalidateQueries({ queryKey: ['projects', slug] });
  const origin = useQuery({
    queryKey: ['projects', slug, 'origin', note.id],
    queryFn: () => api.getOrigin(slug, note.id),
    enabled: note.isProvisional,
  });
  const keep = useMutation({
    mutationFn: () => api.keepNote(slug, note.id),
    onSuccess: async (kept) => {
      onKept(kept);
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deleteNote(slug, note.id),
    onSuccess: async () => {
      navigate(provisionalPath(slug));
      queries.removeQueries({ queryKey: ['projects', slug, 'note'] });
      await refresh();
    },
  });
  // 文字やボタンが減っても、下の本文を動かさない。
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    if (note.isProvisional) setHeight(box.current?.offsetHeight ?? 0);
  });
  if (!note.isProvisional) {
    return (
      <p className="notice calm" role="status" style={{ minHeight: height }}>
        通常のノートになりました
      </p>
    );
  }
  const agent = origin.data?.name;
  return (
    <>
      <div ref={box} className="notice calm">
        <span>
          {agent ? (
            <>
              <Link to={notePath(slug, agent)}>{agent}</Link>が書いた仮のノートです
            </>
          ) : (
            'エージェントが書いた仮のノートです'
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
