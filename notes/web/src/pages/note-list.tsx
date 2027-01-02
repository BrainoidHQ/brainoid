import {
  dayLabel,
  dayTitle,
  noteKey,
  noteTitleSchema,
  type ProjectSummary,
  type SearchResult,
  TASKS_TITLE,
} from '@brainoid/notes-contract';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { canRecord } from '../ai.ts';
import { api } from '../api.ts';
import { notePath, provisionalPath, settingsPath, WANTS_NEW } from '../links.ts';
import { type ListForm, ListFormChoices, useListForm } from '../parts/list-form.tsx';
import { MoreButton } from '../parts/more-button.tsx';
import { NoteGrid } from '../parts/note-grid.tsx';
import { NoteLines } from '../parts/note-lines.tsx';
import { useToday } from '../parts/today.ts';
import { RecordingDialog } from '../recordings/dialog.tsx';
import { meetingTitle } from '../recordings/files.ts';
import { InProject } from './in-project.tsx';

export function NoteListRoute() {
  return <InProject>{(project) => <NoteList key={project.id} project={project} />}</InProject>;
}

/** ふだんは最近のノート。上の帯で言葉を探すと、同じ場所に結果が出る。 */
function NoteList({ project }: { project: ProjectSummary }) {
  const { slug } = project;
  const [params] = useSearchParams();
  const query = (params.get('q') ?? '').trim();
  const [form, setForm] = useListForm();
  return (
    <>
      <title>{`${project.name} | Brainoid Notes`}</title>
      <nav className="bar">
        <h1>{project.name}</h1>
        {/* 探した結果は、見つかった場所の文も読めるように、いつもリストで見せる。 */}
        {!query && <ListFormChoices form={form} onChoose={setForm} />}
        <Link to={settingsPath(slug)}>設定</Link>
      </nav>
      {query ? (
        <Found slug={slug} query={query} />
      ) : (
        <>
          <Shortcuts project={project} />
          <Recent slug={slug} form={form} />
        </>
      )}
    </>
  );
}

/**
 * いつも使う2つのノートへの入口。まだなければ、書き始めたときにできる。改名した別のノートには行かない。
 * 会議のあとに録音だけがあるときは、ノートを作らなくても、ここから始められる。
 */
function Shortcuts({ project }: { project: ProjectSummary }) {
  const { slug } = project;
  const today = useToday();
  const navigate = useNavigate();
  const [isRecording, setRecording] = useState(false);
  return (
    <nav className="shortcuts" aria-label="いつも使うノート">
      <Link to={notePath(slug, dayTitle(today))} state={WANTS_NEW}>
        今日 {dayLabel(today)}
      </Link>
      <Link to={notePath(slug, TASKS_TITLE)} state={WANTS_NEW}>
        {TASKS_TITLE}
      </Link>
      {canRecord(project) && (
        <button type="button" className="quiet" onClick={() => setRecording(true)}>
          録音から議事録
        </button>
      )}
      {isRecording && (
        <RecordingDialog
          slug={slug}
          findNote={(startedAt) => api.createNote(slug, meetingTitle(startedAt), 'note')}
          onStarted={({ title }) => navigate(notePath(slug, title))}
          onClose={() => setRecording(false)}
        />
      )}
    </nav>
  );
}

function Recent({ slug, form }: { slug: string; form: ListForm }) {
  const list = useInfiniteQuery({
    queryKey: ['projects', slug, 'notes'],
    queryFn: ({ pageParam }) => api.listNotes(slug, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    // 戻ってきたら、いま書いたノートが先頭に見えるようにする。
    staleTime: 0,
  });
  const notes = list.data?.pages.flatMap((each) => each.notes) ?? [];
  const provisional = list.data?.pages[0]?.provisional ?? 0;
  return (
    <>
      {provisional > 0 && (
        <Link className="provisional" to={provisionalPath(slug)}>
          エージェントが書いた仮のノートが{provisional}件あります
        </Link>
      )}
      {form === 'grid' ? (
        <NoteGrid slug={slug} pathOf={(title) => notePath(slug, title)} notes={notes} />
      ) : (
        <NoteLines slug={slug} notes={notes} />
      )}
      {list.isSuccess && notes.length === 0 && provisional === 0 && (
        <p className="empty">まだノートがありません。上の「＋」を押すと書き始められます。</p>
      )}
      <MoreButton list={list} />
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
      <NoteLines slug={slug} notes={results} />
      {shown && (
        <p className={results.length ? 'unseen' : 'empty'} role="status">
          {results.length
            ? `${results.length}件見つかりました`
            : `「${shown}」を含むノートはまだありません`}
        </p>
      )}
      <MoreButton list={list} />
    </>
  );
}

interface CreateProps {
  slug: string;
  words: string;
  results: readonly SearchResult[];
}

/** 探した言葉を、そのままタイトルにして書き始める。同じタイトルのノートがもうあれば、結果から開ける。 */
function Create({ slug, words, results }: CreateProps) {
  const title = noteTitleSchema.safeParse(words);
  if (!title.success || results.some((each) => noteKey(each.title) === noteKey(title.data))) {
    return null;
  }
  return (
    <Link className="provisional" to={notePath(slug, title.data)} state={WANTS_NEW}>
      「{title.data}」というノートを作成
    </Link>
  );
}
