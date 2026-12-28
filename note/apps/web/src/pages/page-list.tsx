import { type ProjectSummary, pageTitleSchema } from '@brainoid/contract';
import {
  keepPreviousData,
  type UseInfiniteQueryResult,
  useInfiniteQuery,
} from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api } from '../api.ts';
import { pagePath, provisionalPath, settingsPath, WANTS_NEW } from '../links.ts';
import { Notice } from '../parts/notice.tsx';
import { PageLines } from '../parts/page-lines.tsx';
import { InProject } from './in-project.tsx';

export function PageListRoute() {
  return <InProject>{(project) => <PageList key={project.id} project={project} />}</InProject>;
}

const SEARCH_DELAY_MS = 150;

/** 書くのも探すのも、同じ1行から始める。書いている間は、合うページが下に出る。 */
function PageList({ project }: { project: ProjectSummary }) {
  const { slug } = project;
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [typed, setTyped] = useState(params.get('q') ?? '');
  const [query, setQuery] = useState(typed.trim());
  const [problem, setProblem] = useState<string | null>(null);

  // 探した言葉はURLに残す。結果を開いてから戻ったときに、続きから見られる。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 文字が変わったときだけ動かす
  useEffect(() => {
    const next = typed.trim();
    if (next === query) return;
    const timer = setTimeout(() => {
      setQuery(next);
      setParams(next ? { q: next } : {}, { replace: true });
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  function open(event: FormEvent) {
    event.preventDefault();
    const title = pageTitleSchema.safeParse(typed);
    if (!typed.trim()) return;
    if (title.success) navigate(pagePath(slug, title.data), { state: WANTS_NEW });
    else setProblem(title.error.issues[0]?.message ?? null);
  }

  return (
    <>
      <title>{`${project.name} | Brainoid Note`}</title>
      <nav className="bar">
        <h1>{project.name}</h1>
        <Link to={settingsPath(slug)}>設定</Link>
      </nav>
      <form onSubmit={open}>
        <div className="line first-line">
          <input
            className="body"
            aria-label="タイトルを書いて開く、言葉で探す"
            placeholder="タイトルを書く、探す"
            value={typed}
            onChange={(event) => {
              setTyped(event.currentTarget.value);
              setProblem(null);
            }}
            autoComplete="off"
            enterKeyHint="go"
            // biome-ignore lint/a11y/noAutofocus: 開いたらすぐに、書くか探すかを始められるようにする
            autoFocus
          />
          <button type="submit" disabled={!typed.trim()}>
            開く
          </button>
        </div>
        {problem && (
          <p className="notice" role="alert">
            {problem}
          </p>
        )}
      </form>
      {query ? <Found slug={slug} query={query} /> : <Recent slug={slug} />}
    </>
  );
}

function Recent({ slug }: { slug: string }) {
  const list = useInfiniteQuery({
    queryKey: ['projects', slug, 'pages'],
    queryFn: ({ pageParam }) => api.listPages(slug, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    // 戻ってきたら、いま書いたページが先頭に見えるようにする。
    staleTime: 0,
  });
  const pages = list.data?.pages.flatMap((each) => each.pages) ?? [];
  const provisional = list.data?.pages[0]?.provisional ?? 0;
  return (
    <>
      {provisional > 0 && (
        <Link className="provisional" to={provisionalPath(slug)}>
          エージェントが書いた仮のページが{provisional}つあります
        </Link>
      )}
      <PageLines slug={slug} pages={pages} />
      {list.isSuccess && pages.length === 0 && provisional === 0 && (
        <p className="empty">
          まだページがありません。上の行にタイトルを書いて、Enterを押してください。
        </p>
      )}
      <More list={list} />
    </>
  );
}

function Found({ slug, query }: { slug: string; query: string }) {
  const list = useInfiniteQuery({
    queryKey: ['projects', slug, 'search', query],
    queryFn: ({ pageParam }) => api.search(slug, query, pageParam),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  const results = list.data?.pages.flatMap((each) => each.results) ?? [];
  const isEmpty = list.isSuccess && !list.isPlaceholderData && results.length === 0;
  return (
    <>
      <PageLines slug={slug} pages={results} />
      <p className={isEmpty ? 'empty' : 'unseen'} role="status">
        {isEmpty
          ? `「${query}」を含むページはまだありません。開くと、新しく書けます。`
          : `${results.length}ページ見つかりました`}
      </p>
      <More list={list} />
    </>
  );
}

function More({ list }: { list: UseInfiniteQueryResult<unknown> }) {
  return (
    <>
      <Notice error={list.error} onRetry={() => list.refetch()} />
      {list.hasNextPage && (
        <button
          type="button"
          className="more"
          disabled={list.isFetchingNextPage}
          onClick={() => list.fetchNextPage()}
        >
          続きを表示
        </button>
      )}
    </>
  );
}
