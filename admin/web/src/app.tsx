import { Logo } from '@brainoid/shared-web/parts/logo.tsx';
import { Rescue } from '@brainoid/shared-web/parts/rescue.tsx';
import { Link, Navigate, Outlet, Route, Routes, useLocation } from 'react-router';
import type { Given } from './api.ts';
import { COUPONS_PATH, EMERGENCY_PATH, PEOPLE_PATH, PUBLICATIONS_PATH } from './links.ts';
import { CouponsPage } from './pages/coupons.tsx';
import { EmergencyPage } from './pages/emergency.tsx';
import { HomePage } from './pages/home.tsx';
import { PeoplePage } from './pages/people.tsx';
import { PublicationsPage } from './pages/publications.tsx';

/** Brainoid Admin。運営する人だけが使う、どの製品の管理もまとめた画面。 */
export function AdminApp(given: Given) {
  return (
    <Routes>
      <Route element={<Frame />}>
        <Route index element={<HomePage {...given} />} />
        <Route path={PEOPLE_PATH} element={<PeoplePage />} />
        <Route path={COUPONS_PATH} element={<CouponsPage {...given} />} />
        <Route path={EMERGENCY_PATH} element={<EmergencyPage />} />
        <Route path={PUBLICATIONS_PATH} element={<PublicationsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

function Frame() {
  const { pathname } = useLocation();
  return (
    <>
      <header className="top">
        <Link to="/" className="wordmark">
          <Logo product="admin" />
        </Link>
      </header>
      <main className="page">
        <Rescue place={pathname}>
          <Outlet />
        </Rescue>
      </main>
    </>
  );
}
