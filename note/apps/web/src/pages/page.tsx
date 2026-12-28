import {
  type Member,
  type PageKind,
  type PageSummary,
  type ProjectSummary,
  pageKey,
  pageTitleSchema,
} from '@brainoid/contract';
import type { Peer } from '@brainoid/document';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router';
import { canAsk } from '../ai.ts';
import { api } from '../api.ts';
import { useMe } from '../app.tsx';
import { KindPicker } from '../editor/kind-picker.tsx';
import { PageBody } from '../editor/page-body.tsx';
import { connectionsKey, historyPath, pagePath, projectPath, WANTS_NEW } from '../links.ts';
import { Avatar } from '../parts/avatar.tsx';
import { Confirm } from '../parts/confirm.tsx';
import { saveFile } from '../parts/download.ts';
import { Menu } from '../parts/menu.tsx';
import { Notice } from '../parts/notice.tsx';
import { InProject } from './in-project.tsx';
import { Provisional } from './provisional.tsx';
import { Related } from './related.tsx';

export const pageQuery = (slug: string, title: string) => [
  'projects',
  slug,
  'page',
  pageKey(title),
];

export function PageRoute() {
  return <InProject>{(project) => <PageAt project={project} />}</InProject>;
}

/** URLのタイトルから、ページを探す。 */
function PageAt({ project }: { project: ProjectSummary }) {
  const { slug } = project;
  const { title: asked = '' } = useParams();
  const valid = pageTitleSchema.safeParse(asked);
  const title = valid.data ?? '';
  const navigate = useNavigate();
  const location = useLocation();
  const queries = useQueryClient();
  const page = useQuery({
    queryKey: pageQuery(slug, title),
    queryFn: () => api.findPage(slug, title),
    enabled: valid.success,
    staleTime: 0,
    // まだないページを開いて待っている間に、ほかの人が書き始めたら、それを見せる。
    refetchInterval: ({ state }) => (state.data === null ? 5_000 : false),
  });
  // 一覧でタイトルを書いて開いたときは、そのタイトルのページがほしい。改名した別のページではない。
  const isOldName = page.data && pageKey(page.data.title) !== pageKey(title);
  const current = isOldName && location.state === WANTS_NEW ? null : page.data;
  // 「まだない」という古い答えで開くと、その後に書かれた本文が見えない。確かめ直すまで待つ。
  const isKnown = current || (current === null && page.isFetchedAfterMount);
  const opened = useOpened(isKnown ? current : undefined, title);

  function show(next: PageSummary) {
    queries.setQueryData(pageQuery(slug, next.title), next);
    // 同じタイトルなら動かさない。一覧のまとめ方が、URLに残っているため。
    if (next.title !== asked) navigate(pagePath(slug, next.title), { replace: true });
  }
  // 前のタイトルや、大文字と小文字の違うURLで開いたら、今のタイトルのURLに直す。
  // biome-ignore lint/correctness/useExhaustiveDependencies: showは、中で使う値がslugで決まる
  useEffect(() => {
    if (current && current.title !== asked) show(current);
  }, [current, asked, slug]);

  if (!valid.success) return <Navigate to={projectPath(slug)} replace />;
  if (page.error && !opened) return <Notice error={page.error} onRetry={() => page.refetch()} />;
  if (!opened) return null;
  return (
    <OpenedPage
      key={opened.key}
      project={project}
      page={current ?? null}
      title={current?.title ?? opened.title}
      onRenamed={show}
      onRetitle={(next) => {
        opened.addTitle(next);
        navigate(pagePath(slug, next), { replace: true });
      }}
      onStart={opened.start}
      onCreated={(created) => queries.setQueryData(pageQuery(slug, title), created)}
    />
  );
}

interface Opened {
  key: number;
  id: string | null;
  /** まだないページを、書き始めた。次に見つかる同じ名前のページは、自分が書いているもの。 */
  isStarted: boolean;
  /** 開いている間に名乗ったタイトル。最後が今のもの。 */
  titles: readonly string[];
}
let nextKey = 0;

/**
 * いま開いているページ。タイトルが変わっても、まだないページを書き始めて本物になっても、
 * 同じページである限り同じkeyを返す。書いている途中で、編集画面を作り直さないため。
 */
function useOpened(page: PageSummary | null | undefined, title: string) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const isNamed = opened?.titles.includes(title) ?? false;

  let current = opened;
  if (page && opened && isNamed && opened.isStarted && opened.id === null) {
    current = { ...opened, id: page.id };
  } else if (page && opened?.id === page.id) {
    if (!isNamed) current = { ...opened, titles: [...opened.titles, title] };
  } else if (page === undefined) {
    if (!isNamed) current = null;
  } else if (page || !isNamed) {
    current = { key: nextKey++, id: page?.id ?? null, isStarted: false, titles: [title] };
  }
  if (current !== opened) setOpened(current);

  return (
    current && {
      key: current.key,
      title: current.titles.at(-1) ?? title,
      addTitle: (next: string) => setOpened({ ...current, titles: [...current.titles, next] }),
      start: () => setOpened({ ...current, isStarted: true }),
    }
  );
}

interface OpenedPageProps {
  project: ProjectSummary;
  page: PageSummary | null;
  title: string;
  onRenamed(page: PageSummary): void;
  /** まだないページのタイトルを変える。 */
  onRetitle(title: string): void;
  onStart(): void;
  onCreated(page: PageSummary): void;
}

const NO_MEMBERS: Member[] = [];

function OpenedPage({
  project,
  page,
  title,
  onRenamed,
  onRetitle,
  onStart,
  onCreated,
}: OpenedPageProps) {
  const me = useMe();
  const { slug } = project;
  const queries = useQueryClient();
  const [peers, setPeers] = useState<readonly Peer[]>([]);
  const members = useQuery({
    queryKey: ['projects', slug, 'members'],
    queryFn: () => api.listMembers(slug),
  });
  const rename = useMutation({
    mutationFn: async (next: string) => page && api.renamePage(slug, page.id, next),
    onSuccess: (renamed, next) => {
      if (renamed) showLatest(renamed);
      else if (isOpen.current) onRetitle(next);
    },
  });
  // 返事を待つ間に、ほかのページへ移っていることがある。そこから連れ戻さない。
  const isOpen = useRef(false);
  useLayoutEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  function showLatest(latest: PageSummary) {
    if (isOpen.current) onRenamed(latest);
  }

  // まだないページで選んだ種類。書き始めたときに、この種類で作る。
  const [draftKind, setDraftKind] = useState<PageKind>('page');
  const changeKind = useMutation({
    mutationFn: ({ id, kind }: { id: string; kind: PageKind }) => api.changeKind(slug, id, kind),
    onSuccess: (changed) => {
      showLatest(changed);
      return queries.invalidateQueries({ queryKey: connectionsKey(slug) });
    },
  });
  const kind = changeKind.isPending ? changeKind.variables.kind : (page?.kind ?? draftKind);

  function create(created: PageSummary) {
    onCreated(created);
    // 作っている間に選び直したか、ほかの人が同時に作っていた。
    if (draftKind !== 'page' && created.kind === 'page') {
      changeKind.mutate({ id: created.id, kind: draftKind });
    }
  }

  async function refresh() {
    if (page) showLatest(await api.getPage(slug, page.id));
  }

  return (
    <>
      <title>{`${title} | ${project.name}`}</title>
      <nav className="bar">
        <Link to={projectPath(slug)}>{project.name}</Link>
        <Peers peers={peers.filter((peer) => peer.user.id !== me.id)} />
        {page && <PageMenu slug={slug} page={page} />}
      </nav>
      {page && <Provisional slug={slug} page={page} onKept={showLatest} />}
      <PageBody
        me={me}
        slug={slug}
        title={title}
        kind={kind}
        pageId={page?.id ?? null}
        members={members.data ?? NO_MEMBERS}
        canAsk={canAsk(project)}
        isOwner={project.role === 'owner'}
        autoFocus={page === null}
        onStart={onStart}
        onCreated={create}
        onChanged={() => void refresh().catch(() => {})}
        onSaved={() => void queries.invalidateQueries({ queryKey: connectionsKey(slug) })}
        onPeers={setPeers}
        kindPicker={
          <KindPicker
            kind={kind}
            isPending={changeKind.isPending}
            onChange={(next) => {
              if (page) changeKind.mutate({ id: page.id, kind: next });
              else setDraftKind(next);
            }}
          />
        }
      >
        <Title title={title} onCommit={(next) => rename.mutate(next)} />
        <Notice error={rename.error ?? changeKind.error} />
      </PageBody>
      <Related slug={slug} title={title} isDraft={page === null} />
    </>
  );
}

/** いま同じページを開いている人。 */
function Peers({ peers }: { peers: readonly Peer[] }) {
  const people = new Map(peers.map(({ user }) => [user.id, user]));
  return (
    <ul className="peers" aria-label="いま開いている人">
      {[...people.values()].map((user) => (
        <li key={user.id} title={user.name}>
          <Avatar name={user.name} photoUrl={user.photoUrl} />
          <span className="unseen">{user.name}</span>
        </li>
      ))}
    </ul>
  );
}

function Title({ title, onCommit }: { title: string; onCommit(title: string): void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState(title);
  const [problem, setProblem] = useState<string | null>(null);
  const [shown, setShown] = useState(title);
  if (shown !== title) {
    setShown(title);
    setDraft(title);
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: 文字が変わるたびに、高さを合わせ直す
  useEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = '0';
    element.style.height = `${element.scrollHeight}px`;
  }, [draft]);

  function commit() {
    const next = pageTitleSchema.safeParse(draft);
    if (!draft.trim()) setDraft(title);
    else if (!next.success) setProblem(next.error.issues[0]?.message ?? null);
    else if (next.data !== title) onCommit(next.data);
    else setDraft(title);
  }

  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') setDraft(title);
    const atEnd = event.currentTarget.selectionStart === draft.length;
    if (event.key === 'Enter' || (event.key === 'ArrowDown' && atEnd)) {
      event.preventDefault();
      document.querySelector<HTMLElement>('.text')?.focus();
    }
  }

  return (
    <>
      <h1 className="title">
        <textarea
          ref={field}
          rows={1}
          aria-label="タイトル"
          aria-invalid={problem !== null}
          value={draft}
          onChange={(event) => {
            setDraft(event.currentTarget.value.replace(/\n/g, ''));
            setProblem(null);
          }}
          onBlur={commit}
          onKeyDown={handleKey}
        />
      </h1>
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
    </>
  );
}

function PageMenu({ slug, page }: { slug: string; page: PageSummary }) {
  const navigate = useNavigate();
  const queries = useQueryClient();
  const [asking, setAsking] = useState(false);
  const save = useMutation({
    mutationFn: async () => {
      const markdown = await api.getMarkdown(slug, page.id);
      saveFile(new Blob([markdown], { type: 'text/markdown' }), `${page.title}.md`);
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deletePage(slug, page.id),
    onSuccess: async () => {
      navigate(projectPath(slug));
      queries.removeQueries({ queryKey: pageQuery(slug, page.title) });
      await queries.invalidateQueries({ queryKey: ['projects', slug] });
    },
  });
  return (
    <>
      <Menu label="ページの操作">
        <button type="button" onClick={() => navigate(historyPath(slug, page.id))}>
          履歴
        </button>
        <button type="button" onClick={() => save.mutate()}>
          Markdownで保存
        </button>
        <button type="button" className="danger" onClick={() => setAsking(true)}>
          削除
        </button>
      </Menu>
      <Notice error={save.error} />
      {asking && (
        <Confirm
          title={`「${page.title}」を削除しますか？`}
          action="削除"
          pending={remove.isPending}
          error={remove.error}
          onConfirm={() => remove.mutate()}
          onClose={() => setAsking(false)}
        >
          30日以内なら、プロジェクトの設定から元に戻せます。
        </Confirm>
      )}
    </>
  );
}
