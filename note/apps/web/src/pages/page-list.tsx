import {
  type ProjectSummary,
  pageKey,
  pageTitleSchema,
  type SearchResult,
} from '@brainoid/contract';
import {
  keepPreviousData,
  type UseInfiniteQueryResult,
  useInfiniteQuery,
} from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api.ts';
import { pagePath, provisionalPath, settingsPath, WANTS_NEW } from '../links.ts';
import { Choice, Choices } from '../parts/choice.tsx';
import { Notice } from '../parts/notice.tsx';
import { PageGrid } from '../parts/page-grid.tsx';
import { PageLines } from '../parts/page-lines.tsx';
import { InProject } from './in-project.tsx';

export function PageListRoute() {
  return <InProject>{(project) => <PageList key={project.id} project={project} />}</InProject>;
}

/** ふだんは最近のページ。上の帯で言葉を探すと、同じ場所に結果が出る。 */
function PageList({ project }: { project: ProjectSummary }) {
  const { slug } = project;
  const [params] = useSearchParams();
  const query = (params.get('q') ?? '').trim();
  const [form, setForm] = useListForm();
  return (
    <>
      <title>{`${project.name} | Brainoid Note`}</title>
      <nav className="bar">
        <h1>{project.name}</h1>
        {/* 探した結果は、見つかった場所の文も読めるように、いつもリストで見せる。 */}
        {!query && (
          <Choices label="一覧の形式">
            <Choice isChosen={form === 'list'} onChoose={() => setForm('list')}>
              リスト
            </Choice>
            <Choice isChosen={form === 'grid'} onChoose={() => setForm('grid')}>
              グリッド
            </Choice>
          </Choices>
        )}
        <Link to={settingsPath(slug)}>設定</Link>
      </nav>
      {query ? <Found slug={slug} query={query} /> : <Recent slug={slug} form={form} />}
    </>
  );
}

type ListForm = 'list' | 'grid';
const LIST_FORM = 'brainoid-list-form';

/** 選んだ形式は、このブラウザに覚えておく。覚えられない設定のブラウザでも、切り替えはできる。 */
function useListForm(): [ListForm, (form: ListForm) => void] {
  const [form, setForm] = useState<ListForm>(() => {
    try {
      return localStorage.getItem(LIST_FORM) === 'grid' ? 'grid' : 'list';
    } catch {
      return 'list';
    }
  });
  const choose = (next: ListForm) => {
    setForm(next);
    try {
      localStorage.setItem(LIST_FORM, next);
    } catch {
      // 次に開いたときに、リストに戻るだけ。
    }
  };
  return [form, choose];
}

function Recent({ slug, form }: { slug: string; form: ListForm }) {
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
      {form === 'grid' ? (
        <PageGrid slug={slug} pages={pages} />
      ) : (
        <PageLines slug={slug} pages={pages} />
      )}
      {list.isSuccess && pages.length === 0 && provisional === 0 && (
        <p className="empty">まだページがありません。上の「＋」を押すと、書き始められます。</p>
      )}
      <More list={list} />
    </>
  );
}

function Found({ slug, query }: { slug: string; query: string }) {
  const list = useInfiniteQuery({
    queryKey: ['projects', slug, 'search', query],
    queryFn: async ({ pageParam }) => ({ query, ...(await api.search(slug, query, pageParam)) }),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  const results = list.data?.pages.flatMap((each) => each.results) ?? [];
  // 次の結果を待つ間は、前の言葉の結果が見えている。文もその言葉のままにして、結果と食い違わせない。
  const shown = list.data?.pages[0]?.query;
  return (
    <>
      {shown && <Create slug={slug} words={shown} results={results} />}
      <PageLines slug={slug} pages={results} />
      {shown && (
        <p className={results.length ? 'unseen' : 'empty'} role="status">
          {results.length
            ? `${results.length}ページ見つかりました`
            : `「${shown}」を含むページはまだありません`}
        </p>
      )}
      <More list={list} />
    </>
  );
}

interface CreateProps {
  slug: string;
  words: string;
  results: readonly SearchResult[];
}

/** 探した言葉を、そのままタイトルにして書き始める。同じタイトルのページがもうあれば、結果から開ける。 */
function Create({ slug, words, results }: CreateProps) {
  const title = pageTitleSchema.safeParse(words);
  if (!title.success || results.some((each) => pageKey(each.title) === pageKey(title.data))) {
    return null;
  }
  return (
    <Link className="provisional" to={pagePath(slug, title.data)} state={WANTS_NEW}>
      「{title.data}」というページを作る
    </Link>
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
