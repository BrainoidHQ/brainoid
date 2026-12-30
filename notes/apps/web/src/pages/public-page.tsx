import { pageKey } from '@brainoid/contract';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { Link, useParams } from 'react-router';
import { ApiError, api } from '../api.ts';
import { useSession } from '../auth.tsx';
import { getContactEmail } from '../contact.ts';
import { ContactLink } from '../parts/contact-link.tsx';
import { Logo } from '../parts/logo.tsx';
import { MarkdownView } from '../parts/markdown-view.tsx';
import { Notice } from '../parts/notice.tsx';
import { PublicLinks } from '../parts/page-link.tsx';
import { FactList } from '../parts/value-text.tsx';

/** リンクの行き先はPublicLinksから引くので、プロジェクトはいらない。画面も、どのプロジェクトかを知らない。 */
const NO_PROJECT = '';

/** 一般公開したページ。ログインしていない人も読める。書き換えることはできない。 */
export function PublicPageRoute() {
  const { publicId = '' } = useParams();
  // ログインの状態がわかると、読んだものがいったん捨てられる。わかってから読む。
  const { account } = useSession();
  const page = useQuery({
    queryKey: ['public', publicId],
    queryFn: () => api.readPublicPage(publicId),
    enabled: account !== undefined,
  });
  const links = useMemo(
    () => new Map(page.data?.links.map((link) => [pageKey(link.title), link.publicId])),
    [page.data],
  );
  const contactEmail = getContactEmail();
  // 公開をやめたあとに読み直したら、前に読んだものも見せない。
  const isGone = page.error instanceof ApiError && page.error.code === 'not_found';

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
            <title>ページを開けません | Brainoid Notes</title>
            <h1>ページを開けません</h1>
            <p>{page.error?.message}</p>
          </>
        ) : page.data ? (
          <PublicLinks value={links}>
            <title>{`${page.data.title} | Brainoid Notes`}</title>
            <article className="sheet public">
              <h1>{page.data.title}</h1>
              <FactList slug={NO_PROJECT} facts={page.data.facts} />
              <MarkdownView slug={NO_PROJECT} markdown={page.data.markdown} hasFigures />
            </article>
            <footer className="public-note">
              Brainoid Notesを使っている人が、一般公開したページです。
              {contactEmail && (
                <>
                  問題があるときは、
                  <ContactLink email={contactEmail} about="公開ページの問題" />
                  に知らせてください。
                </>
              )}
            </footer>
          </PublicLinks>
        ) : (
          <Notice error={page.error} onRetry={() => page.refetch()} />
        )}
      </main>
    </>
  );
}
