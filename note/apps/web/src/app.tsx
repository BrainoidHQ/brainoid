import type { Me } from '@brainoid/contract';
import { useQuery } from '@tanstack/react-query';
import { lazy, Suspense, useEffect } from 'react';
import { Navigate, Outlet, Route, Routes, useOutletContext } from 'react-router';
import { ApiError, api } from './api.ts';
import { useSession } from './auth.tsx';
import { AccountPage } from './pages/account.tsx';
import { AdminPage, Admins } from './pages/admin/admin.tsx';
import { CouponsPage } from './pages/admin/coupons.tsx';
import { PeoplePage } from './pages/admin/people.tsx';
import { PublicationsPage } from './pages/admin/publications.tsx';
import { CouponPage } from './pages/coupon.tsx';
import { HistoryRoute } from './pages/history.tsx';
import { InvitePage } from './pages/invite.tsx';
import { NewPageRoute } from './pages/new-page.tsx';
import { PageListRoute } from './pages/page-list.tsx';
import { ProjectsPage } from './pages/projects.tsx';
import { ProvisionalRoute } from './pages/provisional.tsx';
import { InviteRequired, SignIn, Stopped } from './pages/sign-in.tsx';
import { TopBar } from './pages/top-bar.tsx';
import { Notice } from './parts/notice.tsx';

// 編集画面は大きいので、一覧を先に出してから読み込む。
const loadPage = () => import('./pages/page.tsx');
const PageRoute = lazy(async () => ({ default: (await loadPage()).PageRoute }));
const ChatRoute = lazy(async () => ({
  default: (await import('./pages/chat.tsx')).ChatRoute,
}));
const SettingsRoute = lazy(async () => ({
  default: (await import('./pages/settings.tsx')).SettingsRoute,
}));
const PublicPageRoute = lazy(async () => ({
  default: (await import('./pages/public-page.tsx')).PublicPageRoute,
}));

export function App() {
  return (
    <Routes>
      <Route path="/invite" element={<InvitePage />} />
      <Route path="/coupon" element={<CouponPage />} />
      <Route
        path="/p/:publicId"
        element={
          <Suspense>
            <PublicPageRoute />
          </Suspense>
        }
      />
      <Route element={<Members />}>
        <Route index element={<ProjectsPage />} />
        <Route path="/account" element={<AccountPage />} />
        <Route path="/admin" element={<Admins />}>
          <Route index element={<AdminPage />} />
          <Route path="coupons" element={<CouponsPage />} />
          <Route path="people" element={<PeoplePage />} />
          <Route path="publications" element={<PublicationsPage />} />
        </Route>
        <Route path="/projects/:slug">
          <Route index element={<PageListRoute />} />
          <Route path="notes/:title" element={<PageRoute />} />
          <Route path="new" element={<NewPageRoute />} />
          <Route path="chat/:chatId?" element={<ChatRoute />} />
          <Route path="settings" element={<SettingsRoute />} />
          <Route path="provisional" element={<ProvisionalRoute />} />
          <Route path="history/:pageId" element={<HistoryRoute />} />
          {/* URLの後ろを削って「notes」で終わったときなど。ページの一覧は、プロジェクトの最初の画面にある。 */}
          <Route path="*" element={<Navigate to=".." replace />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export const useMe = () => useOutletContext<Me>();

/** ログインと登録が済んだ人だけを中へ通す。 */
function Members() {
  const { account, signOut } = useSession();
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
    void loadPage();
    void import('./sync/connect.ts').then(({ sendLeftovers }) => sendLeftovers(userId));
  }, [userId]);

  if (account === undefined || isStale) return null;
  if (account === null) return <SignIn />;
  if (session.error instanceof ApiError && session.error.code === 'invite_required') {
    return <InviteRequired />;
  }
  // 使っている途中で止められたときも、開いていた画面の代わりに見せる。
  if (session.error instanceof ApiError && session.error.code === 'account_disabled') {
    return <Stopped message={session.error.message} />;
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

  return (
    <>
      <TopBar me={session.data} />
      <main className="page">
        <Suspense>
          <Outlet context={session.data} />
        </Suspense>
      </main>
    </>
  );
}
