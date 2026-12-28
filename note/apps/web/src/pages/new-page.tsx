import { type ProjectSummary, pageTitleSchema } from '@brainoid/contract';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { pagePath, projectPath, WANTS_NEW } from '../links.ts';
import { TitleField } from '../parts/title-field.tsx';
import { InProject } from './in-project.tsx';

export function NewPageRoute() {
  return <InProject>{(project) => <NewPage project={project} />}</InProject>;
}

/**
 * 白い紙の、タイトルから書き始める。ページはタイトルで引くので、本文はタイトルが決まってから書く。
 * 書いたタイトルのページへ移るだけで、ここではまだ何も作らない。
 */
function NewPage({ project: { slug, name } }: { project: ProjectSummary }) {
  const navigate = useNavigate();
  const location = useLocation();
  const field = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  // この画面でもう一度「＋ 新しいページ」を押したときも、タイトルに戻る。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 開くたびに動かす
  useEffect(() => field.current?.focus(), [location.key]);

  function start() {
    const title = pageTitleSchema.safeParse(draft);
    if (title.success) {
      navigate(pagePath(slug, title.data), { state: WANTS_NEW, replace: true });
      return;
    }
    if (draft.trim()) setProblem(title.error.issues[0]?.message ?? null);
    field.current?.focus();
  }

  return (
    <>
      <title>{`新しいページ | ${name}`}</title>
      <nav className="bar">
        <Link to={projectPath(slug)}>{name}</Link>
      </nav>
      <p className="save-state" />
      <div className="sheet">
        <TitleField
          field={field}
          draft={draft}
          problem={problem}
          placeholder="タイトルを書く"
          onDraft={(next) => {
            setDraft(next);
            setProblem(null);
          }}
          onNext={start}
        />
        <button type="button" className="blank" onClick={start}>
          {draft.trim()
            ? 'Enterか、ここを押すと、本文を書けます'
            : 'タイトルを書くと、本文を書けます'}
        </button>
      </div>
    </>
  );
}
