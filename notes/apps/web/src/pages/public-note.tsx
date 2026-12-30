import { noteKey } from '@brainoid/contract';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError, api } from '../api.ts';
import { useSession } from '../auth.tsx';
import { getContactEmail } from '../contact.ts';
import { ContactLink } from '../parts/contact-link.tsx';
import { Logo } from '../parts/logo.tsx';
import { MarkdownView } from '../parts/markdown-view.tsx';
import { PublicLinks } from '../parts/note-link.tsx';
import { Notice } from '../parts/notice.tsx';
import { FactList } from '../parts/value-text.tsx';

/** リンクの行き先はPublicLinksから引くので、プロジェクトはいらない。画面も、どのプロジェクトかを知らない。 */
const NO_PROJECT = '';

/** 一般公開したノート。ログインしていない人も読める。書き換えることはできない。 */
export function PublicNoteRoute() {
  const { publicId = '' } = useParams();
  // ログインの状態がわかると、読んだものがいったん捨てられる。わかってから読む。
  const { account } = useSession();
  const note = useQuery({
    queryKey: ['public', publicId],
    queryFn: () => api.readPublicNote(publicId),
    enabled: account !== undefined,
  });
  const links = useMemo(
    () => new Map(note.data?.links.map((link) => [noteKey(link.title), link.publicId])),
    [note.data],
  );
  const contactEmail = getContactEmail();
  // 公開をやめたあとに読み直したら、前に読んだものも見せない。
  const isGone = note.error instanceof ApiError && note.error.code === 'not_found';

  return (
    <>
      <header className="top">
        <Link to="/" className="wordmark">
          <Logo />
        </Link>
      </header>
      <main className="page">
        {isGone ? (
          <>
            <title>ノートを開けません | Brainoid Notes</title>
            <h1>ノートを開けません</h1>
            <p>{note.error?.message}</p>
          </>
        ) : note.data ? (
          <PublicLinks value={links}>
            <title>{`${note.data.title} | Brainoid Notes`}</title>
            <article className="sheet public">
              <h1>{note.data.title}</h1>
              <FactList slug={NO_PROJECT} facts={note.data.facts} />
              <MarkdownView slug={NO_PROJECT} markdown={note.data.markdown} hasFigures />
            </article>
            <footer className="public-footer">
              Brainoid Notesを使っている人が、一般公開したノートです。
              {contactEmail && (
                <>
                  問題があるときは、
                  <ContactLink email={contactEmail} about="公開ノートの問題" />
                  に知らせてください。
                </>
              )}
            </footer>
          </PublicLinks>
        ) : (
          <Notice error={note.error} onRetry={() => note.refetch()} />
        )}
      </main>
    </>
  );
}
