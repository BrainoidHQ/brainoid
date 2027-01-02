import { noteTitleSchema, type ProjectSummary } from '@brainoid/notes-contract';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { notePath, projectPath, WANTS_NEW } from '../links.ts';
import { TitleField } from '../parts/title-field.tsx';
import { InProject } from './in-project.tsx';

export function NewNoteRoute() {
  return <InProject>{(project) => <NewNote project={project} />}</InProject>;
}

/**
 * 白い紙の、タイトルから書き始める。ノートはタイトルで引くので、本文はタイトルが決まってから書く。
 * 書いたタイトルのノートへ移るだけで、ここではまだ何も作らない。
 */
function NewNote({ project: { slug, name } }: { project: ProjectSummary }) {
  const navigate = useNavigate();
  const location = useLocation();
  const field = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  // この画面でもう一度「＋ 新しいノート」を押したときも、タイトルに戻る。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 開くたびに動かす
  useEffect(() => field.current?.focus(), [location.key]);

  function start() {
    const title = noteTitleSchema.safeParse(draft);
    if (title.success) {
      navigate(notePath(slug, title.data), { state: WANTS_NEW, replace: true });
      return;
    }
    if (draft.trim()) setProblem(title.error.issues[0]?.message ?? null);
    field.current?.focus();
  }

  return (
    <>
      <title>{`新しいノート | ${name}`}</title>
      <nav className="bar">
        <Link to={projectPath(slug)}>{name}</Link>
      </nav>
      <p className="save-state" />
      <div className="sheet">
        <TitleField
          field={field}
          draft={draft}
          problem={problem}
          placeholder="タイトル"
          onDraft={(next) => {
            setDraft(next);
            setProblem(null);
          }}
          onNext={start}
        />
        <button type="button" className="blank" onClick={start}>
          {draft.trim()
            ? 'Enterキーで本文に移動します'
            : 'タイトルを入力すると、本文を書けるようになります'}
        </button>
      </div>
    </>
  );
}
