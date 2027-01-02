import { LOGIN_FAILED } from '@brainoid/account/contract';
import type { Me } from '@brainoid/shared-contract';
import { Agreement } from '@brainoid/shared-web/agreement.tsx';
import { Members } from '@brainoid/shared-web/members.tsx';
import { Avatar } from '@brainoid/shared-web/parts/avatar.tsx';
import { Logo } from '@brainoid/shared-web/parts/logo.tsx';
import { Rescue } from '@brainoid/shared-web/parts/rescue.tsx';
import { TermsLinks } from '@brainoid/shared-web/parts/terms-links.tsx';
import { TermsNotice } from '@brainoid/shared-web/parts/terms-notice.tsx';
import { getTerms } from '@brainoid/shared-web/terms.ts';
import { accountUrl, notesUrl, signInUrl } from '@brainoid/shared-web/urls.ts';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router';
import { Adding } from './adding.tsx';
import { FilePage } from './file.tsx';
import { FilesPage } from './files.tsx';

/**
 * Brainoid Drive。入れた画像と録音を、プロジェクトをまたいで、見た目から探す。
 * フォルダーはない。どのノートにつながっているかで、たどる。
 */
export function DriveApp({ mayAdd }: { mayAdd: boolean }) {
  const { pathname } = useLocation();
  return (
    <Members guest={<Door />}>
      {(me, setMe) =>
        me.mustAgree ? (
          <Agreement leaving={<Leaving />} onAgreed={setMe} />
        ) : (
          <>
            <TopBar me={me} />
            <main className="page">
              <TermsNotice />
              <Rescue place={pathname}>
                <Routes>
                  <Route index element={<FilesPage mayAdd={mayAdd} />} />
                  <Route path="/files/:fileId" element={<FilePage />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </Rescue>
            </main>
            {mayAdd && <Adding />}
          </>
        )
      }
    </Members>
  );
}

const TopBar = ({ me }: { me: Me }) => (
  <header className="top">
    <Link to="/" className="wordmark">
      <Logo product="drive" />
    </Link>
    <a className="button" href={notesUrl()}>
      Notesを開く
    </a>
    <a href={accountUrl()} aria-label="アカウント" title={me.displayName}>
      <Avatar name={me.displayName} photoUrl={me.photoUrl} />
    </a>
  </header>
);

const Leaving = () => (
  <p className="aside">
    同意しない場合は、<a href={accountUrl()}>アカウントの画面</a>から退会できます。
  </p>
);

/** ログインしていない人に見せる。ログインの画面はAccountにあり、済むと、このページに戻ってくる。 */
function Door() {
  const { pathname, search } = useLocation();
  const terms = getTerms();
  const params = new URLSearchParams(search);
  const hasFailed = params.has(LOGIN_FAILED);
  params.delete(LOGIN_FAILED);
  return (
    <main className="door">
      <title>Brainoid Drive</title>
      <h1>
        <Logo product="drive" />
      </h1>
      <p>ノートに追加した画像と録音を、まとめて管理できます。</p>
      <a
        className="button primary"
        href={signInUrl(params.size ? `${pathname}?${params}` : pathname)}
      >
        ログイン
      </a>
      {hasFailed && (
        <p className="notice" role="alert">
          ログインを完了できませんでした。もう一度試してください
        </p>
      )}
      {terms && (
        <p className="aside">
          <TermsLinks terms={terms} />
        </p>
      )}
    </main>
  );
}
