import type { Me } from '@brainoid/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, type ReactNode, Suspense, useEffect } from 'react';
import { Link, Navigate, Outlet, Route, Routes, useLocation, useOutletContext } from 'react-router';
import { BalanceNotice } from './account/balance-notice.tsx';
import { CouponPage } from './account/coupon.tsx';
import { usesBalance } from './ai.ts';
import { ApiError, api } from './api.ts';
import { useSession } from './auth.tsx';
import { SAVE_PATH } from './links.ts';
import { AccountPage } from './pages/account.tsx';
import { AdminPage, Admins } from './pages/admin/admin.tsx';
import { CouponsPage } from './pages/admin/coupons.tsx';
import { PeoplePage } from './pages/admin/people.tsx';
import { PublicationsPage } from './pages/admin/publications.tsx';
import { Agreement, isLeaving } from './pages/agreement.tsx';
import { FilePage, FilesPage } from './pages/files.tsx';
import { HistoryRoute } from './pages/history.tsx';
import { InvitePage } from './pages/invite.tsx';
import { Landing } from './pages/landing.tsx';
import { NewNoteRoute } from './pages/new-note.tsx';
import { NoteListRoute } from './pages/note-list.tsx';
import { ProjectsPage } from './pages/projects.tsx';
import { ProvisionalRoute } from './pages/provisional.tsx';
import { PublicPlace } from './pages/public-place.tsx';
import { SavePage } from './pages/save.tsx';
import { InviteRequired, SIGNING_IN, SignIn, Stopped, WITHDRAWN } from './pages/sign-in.tsx';
import { TopBar } from './pages/top-bar.tsx';
import { Logo } from './parts/logo.tsx';
import { Notice } from './parts/notice.tsx';
import { Rescue } from './parts/rescue.tsx';
import { TermsNotice } from './parts/terms-notice.tsx';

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
      <Route path="/coupon" element={<CouponPage />} />
      <Route element={<Members />}>
        <Route index element={<ProjectsPage />} />
        <Route path="/account" element={<AccountPage />} />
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

/** まだ使い始めていない人。一般公開しているものは読める。ほかの場所と、ログインを選んだあとは、childrenを見せる。 */
function Outside({ canSignIn = false, children }: { canSignIn?: boolean; children: ReactNode }) {
  const here = useLocation();
  if (here.state === SIGNING_IN) return children;
  return (
    <PublicPlace
      frame={(shown) => (
        <>
          <header className="top">
            <Link to="/" className="wordmark">
              <Logo />
            </Link>
            {canSignIn && (
              <Link className="button" to={here} state={SIGNING_IN} replace={false}>
                ログイン
              </Link>
            )}
          </header>
          <main className="page">{shown}</main>
        </>
      )}
    >
      {children}
    </PublicPlace>
  );
}

export const useMe = () => useOutletContext<Me>();

/** ログインと登録が済んだ人だけを中へ通す。 */
function Members() {
  const { account, signOut } = useSession();
  const { pathname, state } = useLocation();
  const queries = useQueryClient();
  const session = useQuery({
    queryKey: ['session', account?.uid],
    queryFn: api.openSession,
    enabled: Boolean(account),
    staleTime: Number.POSITIVE_INFINITY,
  });

  // 退会したあとの、ほかの端末など。ログインの画面からやり直してもらう。
  const isStale = session.error instanceof ApiError && session.error.code === 'stale_sign_in';
  useEffect(() => {
    if (isStale) void signOut();
  }, [isStale, signOut]);

  const userId = session.data?.id;
  useEffect(() => {
    if (!userId) return;
    // 開く前に読み込んでおく。電波が切れても、サーバーが新しい版に入れ替わっても、開けるように。
    void Promise.allSettled([loadNote(), loadChat(), loadSettings()]);
    void import('./sync/connect.ts').then(({ sendLeftovers }) => sendLeftovers(userId));
  }, [userId]);

  if (account === undefined || isStale) return null;
  if (account === null) {
    // 招待やノートのURLから来た人と、退会したばかりの人には、紹介を見せない。
    if (pathname === '/' && state !== WITHDRAWN) return <Landing />;
    return (
      <Outside canSignIn>
        <SignIn />
      </Outside>
    );
  }
  if (session.error instanceof ApiError && session.error.code === 'invite_required') {
    return (
      <Outside>
        <InviteRequired />
      </Outside>
    );
  }
  // 使っている途中で止められたときも、開いていた画面の代わりに見せる。
  if (session.error instanceof ApiError && session.error.code === 'account_disabled') {
    return <Stopped message={session.error.message} />;
  }
  const join = (me: Me) => queries.setQueryData(['session', account.uid], me);
  if (session.error instanceof ApiError && session.error.code === 'terms_required') {
    return (
      <Outside>
        <Agreement isMember={false} onAgreed={join} />
      </Outside>
    );
  }
  if (session.error && !session.data) {
    return (
      <main className="page">
        <Notice error={session.error} onRetry={() => session.refetch()} />
        <button type="button" className="quiet" onClick={signOut}>
          ログアウト
        </button>
      </main>
    );
  }
  if (!session.data) return null;
  const { mustAgree } = session.data;
  if (mustAgree && !isLeaving(pathname)) return <Agreement isMember onAgreed={join} />;

  return (
    <>
      <TopBar me={session.data} />
      <main className="page">
        {mustAgree && (
          <p className="notice calm">
            新しい利用規約に、まだ同意していません。
            <Link to="/">同意の画面へ</Link>
          </p>
        )}
        {/* アカウントの画面には、閉じたあとも同じことが書いてある。 */}
        {!mustAgree && pathname !== '/account' && (
          <>
            <TermsNotice />
            {usesBalance() && <BalanceNotice />}
          </>
        )}
        <Rescue place={pathname}>
          <Suspense>
            <Outlet context={session.data} />
          </Suspense>
        </Rescue>
      </main>
    </>
  );
}
