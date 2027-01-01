import { BalanceNotice } from '@brainoid/account-web/balance-notice.tsx';
import type { Me } from '@brainoid/contract';
import { Agreement } from '@brainoid/shared-web/agreement.tsx';
import { usesBalance } from '@brainoid/shared-web/ai.ts';
import { usePerson } from '@brainoid/shared-web/login.tsx';
import { Members } from '@brainoid/shared-web/members.tsx';
import { Logo } from '@brainoid/shared-web/parts/logo.tsx';
import { Rescue } from '@brainoid/shared-web/parts/rescue.tsx';
import { TermsNotice } from '@brainoid/shared-web/parts/terms-notice.tsx';
import { accountUrl } from '@brainoid/shared-web/urls.ts';
import { lazy, type ReactNode, Suspense, useEffect, useState } from 'react';
import { Link, matchPath, Navigate, Outlet, Route, Routes, useLocation } from 'react-router';
import { SAVE_PATH, WITHDRAWN_PATH } from './links.ts';
import { AdminPage, Admins } from './pages/admin/admin.tsx';
import { CouponsPage } from './pages/admin/coupons.tsx';
import { PeoplePage } from './pages/admin/people.tsx';
import { PublicationsPage } from './pages/admin/publications.tsx';
import { FilePage, FilesPage } from './pages/files.tsx';
import { HistoryRoute } from './pages/history.tsx';
import { InvitePage } from './pages/invite.tsx';
import { Landing } from './pages/landing.tsx';
import { Leaving } from './pages/leaving.tsx';
import { NewNoteRoute } from './pages/new-note.tsx';
import { NoteListRoute } from './pages/note-list.tsx';
import { ProjectsPage } from './pages/projects.tsx';
import { ProvisionalRoute } from './pages/provisional.tsx';
import { PublicPlace } from './pages/public-place.tsx';
import { SavePage } from './pages/save.tsx';
import { SignIn, SignInLink } from './pages/sign-in.tsx';
import { TopBar } from './pages/top-bar.tsx';
import { signedInAt } from './signing-in.ts';
import { forgetUnsent } from './sync/unsent.ts';

// 編集画面は大きいので、一覧を先に出してから読み込む。
const loadNote = () => import('./pages/note.tsx');
const loadChat = () => import('./pages/chat.tsx');
const loadSettings = () => import('./pages/settings.tsx');
const NoteRoute = lazy(async () => ({ default: (await loadNote()).NoteRoute }));
const ChatRoute = lazy(async () => ({ default: (await loadChat()).ChatRoute }));
const SettingsRoute = lazy(async () => ({ default: (await loadSettings()).SettingsRoute }));

export function App() {
  return (
    <Routes>
      <Route path="/invite" element={<InvitePage />} />
      <Route path="/account" element={<ToAccount />} />
      <Route path="/coupon" element={<ToAccount />} />
      <Route path={WITHDRAWN_PATH} element={<Withdrawn />} />
      <Route element={<Inside />}>
        <Route index element={<ProjectsPage />} />
        <Route path={SAVE_PATH} element={<SavePage />} />
        <Route path="/files" element={<FilesPage />} />
        <Route path="/files/:fileId" element={<FilePage />} />
        <Route path="/admin" element={<Admins />}>
          <Route index element={<AdminPage />} />
          <Route path="coupons" element={<CouponsPage />} />
          <Route path="people" element={<PeoplePage />} />
          <Route path="publications" element={<PublicationsPage />} />
        </Route>
        <Route path="/projects/:slug">
          <Route index element={<NoteListRoute />} />
          <Route path="notes/:title" element={<NoteRoute />} />
          <Route path="new" element={<NewNoteRoute />} />
          <Route path="chat/:chatId?" element={<ChatRoute />} />
          <Route path="settings" element={<SettingsRoute />} />
          <Route path="provisional" element={<ProvisionalRoute />} />
          <Route path="history/:noteId" element={<HistoryRoute />} />
          {/* URLの後ろを削って「notes」で終わったときなど。ノートの一覧は、プロジェクトの最初の画面にある。 */}
          <Route path="*" element={<Navigate to=".." replace />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

/** アカウントのことは、Accountの同じURLにある。クーポンの合い言葉は#の後ろにあるので、そのまま渡す。 */
function ToAccount() {
  const { pathname, hash } = useLocation();
  useEffect(() => location.replace(accountUrl(pathname + hash)), [pathname, hash]);
  return null;
}

/** 退会した人が、Accountから戻ってくる。送らないまま残っていた文章を、このブラウザから消す。 */
function Withdrawn() {
  const person = usePerson();
  const { hash } = useLocation();
  const [userId] = useState(() => hash.slice(1));
  const isGone = person === null;
  useEffect(() => {
    // 消せなくても、このブラウザの中に残るだけ。30日で消える。
    if (isGone && userId) void forgetUnsent(userId).catch(() => {});
  }, [isGone, userId]);
  return isGone ? <SignIn /> : <Navigate to="/" replace />;
}

/** まだ使い始めていない人。一般公開しているものは読める。ほかの場所と、ログインして戻ったときは、childrenを見せる。 */
function Outside({ canSignIn = false, children }: { canSignIn?: boolean; children: ReactNode }) {
  const { pathname } = useLocation();
  // 読んでいたノートからログインしたのに、何も変わらないと、なぜ入れないのかがわからない。
  if (!canSignIn && signedInAt === pathname) return children;
  return (
    <PublicPlace
      frame={(shown) => (
        <>
          <header className="top">
            <Link to="/" className="wordmark">
              <Logo />
            </Link>
            {canSignIn && <SignInLink className="button" />}
          </header>
          <main className="page">{shown}</main>
        </>
      )}
    >
      {children}
    </PublicPlace>
  );
}

/** 新しい規約に同意しなくても開ける画面。書き出しと、所有者の交代ができる。退会は、Accountの画面でできる。 */
const LEAVING = '/projects/:slug/settings';

function Inside() {
  const { pathname } = useLocation();
  const guest =
    // 招待やノートのURLから来た人には、紹介を見せない。
    pathname === '/' ? (
      <Landing />
    ) : (
      <Outside canSignIn>
        <SignIn />
      </Outside>
    );
  return (
    <Members guest={guest} outside={(shown) => <Outside>{shown}</Outside>}>
      {(me, setMe) =>
        me.mustAgree && !matchPath(LEAVING, pathname) ? (
          <Agreement leaving={<Leaving />} onAgreed={setMe} />
        ) : (
          <Frame me={me} />
        )
      }
    </Members>
  );
}

/** 使っている人の画面。上の帯と知らせは、どこでも同じ。 */
function Frame({ me }: { me: Me }) {
  const { pathname } = useLocation();
  const { id, mustAgree } = me;
  useEffect(() => {
    // 開く前に読み込んでおく。電波が切れても、サーバーが新しい版に入れ替わっても、開けるように。
    void Promise.allSettled([loadNote(), loadChat(), loadSettings()]);
    void import('./sync/connect.ts').then(({ sendLeftovers }) => sendLeftovers(id));
  }, [id]);
  return (
    <>
      <TopBar me={me} />
      <main className="page">
        {mustAgree ? (
          <p className="notice calm">
            新しい利用規約に、まだ同意していません。
            <Link to="/">同意の画面へ</Link>
          </p>
        ) : (
          <>
            <TermsNotice />
            {usesBalance() && <BalanceNotice />}
          </>
        )}
        <Rescue place={pathname}>
          <Suspense>
            <Outlet context={me} />
          </Suspense>
        </Rescue>
      </main>
    </>
  );
}
