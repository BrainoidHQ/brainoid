import { noteKey, type PublicNote, type PublicProject } from '@brainoid/notes-contract';
import { ApiError } from '@brainoid/shared-web/api.ts';
import { getContactEmail } from '@brainoid/shared-web/contact.ts';
import { ContactLink } from '@brainoid/shared-web/parts/contact-link.tsx';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { type ReactNode, useMemo } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import { api } from '../api.ts';
import { isPreview, notePath, previewPath, projectPath } from '../links.ts';
import { MarkdownView } from '../parts/markdown-view.tsx';
import { MoreButton } from '../parts/more-button.tsx';
import { NoteGrid } from '../parts/note-grid.tsx';
import { PublicLinks } from '../parts/note-link.tsx';
import { FactList } from '../parts/value-text.tsx';

/**
 * ログインしていない人や、参加していない人が読む画面。書き換えることはできない。
 * 見せてよいものだけがサーバーから届くので、ここで隠すものはない。
 */
interface PublicViewProps {
  slug: string;
  /** 省くと、公開中のノートの一覧。 */
  title: string | undefined;
  frame(shown: ReactNode): ReactNode;
  /** 公開していないときに見せるもの。非公開なのか、もとからないのかは、ここでもわからない。 */
  children: ReactNode;
}

export function PublicView({ title, ...props }: PublicViewProps) {
  return title === undefined ? <OpenList {...props} /> : <OpenNote title={title} {...props} />;
}

/** 一覧には、本文の中のリンクがない。 */
const NO_LINKS: ReadonlyMap<string, string> = new Map();

const isClosed = (error: unknown) => error instanceof ApiError && error.code === 'not_found';

function OpenNote({ slug, title, frame, children }: PublicViewProps & { title: string }) {
  const note = useQuery({
    queryKey: ['public', slug, 'note', noteKey(title)],
    queryFn: () => api.readPublicNote(slug, title),
  });
  // 公開をやめたあとに読み直したら、前に読んだものも見せない。
  if (isClosed(note.error)) return children;
  if (!note.data) return note.error && frame(<Retry query={note} />);
  const { project, title: current } = note.data;
  return (
    <At path={notePath(project.slug, current)} isHere={project.slug === slug && current === title}>
      {frame(<NoteSheet note={note.data} />)}
    </At>
  );
}

function NoteSheet({ note }: { note: PublicNote }) {
  const { slug, name } = note.project;
  const pathOf = usePathOf(slug);
  const links = useMemo(
    () => new Map(note.links.map((title) => [noteKey(title), pathOf(title)])),
    [note.links, pathOf],
  );
  return (
    <>
      <title>{`${note.title} | ${name}`}</title>
      <nav className="bar">
        <ProjectLink project={note.project} />
      </nav>
      <PublicLinks value={links}>
        <article className="sheet public">
          <h1>{note.title}</h1>
          <FactList slug={slug} facts={note.facts} />
          <MarkdownView slug={slug} markdown={note.markdown} hasFigures />
        </article>
      </PublicLinks>
      <Footer />
    </>
  );
}

function OpenList({ slug, frame, children }: Omit<PublicViewProps, 'title'>) {
  const list = useInfiniteQuery({
    queryKey: ['public', slug, 'notes'],
    queryFn: ({ pageParam }) => api.listPublicNotes(slug, pageParam),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next,
  });
  const project = list.data?.pages[0]?.project;
  const pathOf = usePathOf(project?.slug ?? slug);
  if (isClosed(list.error)) return children;
  if (!project) return list.error && frame(<Retry query={list} />);
  return (
    <At path={projectPath(project.slug)} isHere={project.slug === slug}>
      {frame(
        <>
          <title>{`${project.name} | Brainoid Notes`}</title>
          <nav className="bar">
            <h1>{project.name}</h1>
          </nav>
          <PublicLinks value={NO_LINKS}>
            <NoteGrid
              slug={project.slug}
              pathOf={pathOf}
              notes={list.data?.pages.flatMap(({ notes }) => notes) ?? []}
            />
          </PublicLinks>
          <MoreButton list={list} />
          <Footer />
        </>,
      )}
    </At>
  );
}

interface AtProps {
  path: string;
  isHere: boolean;
  children: ReactNode;
}

/** 前の名前や、大文字と小文字の違うURLで開いたら、今の名前のURLに直す。 */
function At({ path, isHere, children }: AtProps) {
  const { search, hash, state } = useLocation();
  return isHere ? (
    children
  ) : (
    <Navigate to={{ pathname: path, search, hash }} state={state} replace />
  );
}

/** 見え方を確かめている参加者が、リンクをたどっても、確かめる画面のままにする。 */
function usePathOf(slug: string): (title: string) => string {
  const { search } = useLocation();
  const isPreviewing = isPreview(search);
  return useMemo(
    () => (title) => (isPreviewing ? previewPath : String)(notePath(slug, title)),
    [slug, isPreviewing],
  );
}

function ProjectLink({ project: { slug, name } }: { project: PublicProject }) {
  const path = projectPath(slug);
  return <Link to={isPreview(useLocation().search) ? previewPath(path) : path}>{name}</Link>;
}

const Retry = ({ query }: { query: { error: unknown; refetch(): unknown } }) => (
  <Notice error={query.error} onRetry={() => query.refetch()} />
);

function Footer() {
  const contactEmail = getContactEmail();
  return (
    <footer className="public-footer">
      Brainoid Notesの利用者が一般公開したノートです。
      {contactEmail && (
        <>
          問題がある場合は、
          <ContactLink email={contactEmail} about="公開ノートの問題" />
          までお知らせください。
        </>
      )}
    </footer>
  );
}
