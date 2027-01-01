import type { Me } from '@brainoid/contract';
import { type ReactNode, useEffect } from 'react';
import { Outlet, Route, Routes, useLocation, useSearchParams } from 'react-router';
import { usePerson } from '../login.tsx';
import { Members } from '../members.tsx';
import { Logo } from '../parts/logo.tsx';
import { Rescue } from '../parts/rescue.tsx';
import { TermsLinks } from '../parts/terms-links.tsx';
import { getTerms } from '../terms.ts';
import { notesUrl } from '../urls.ts';
import { CouponPage } from './coupon.tsx';
import { AccountPage } from './page.tsx';
import { SignInButtons } from './sign-in-buttons.tsx';

/**
 * Brainoid Account。どの製品でも同じ、ログインと、本人のこと、AIの残高を扱う。
 * ノートなど、製品の中身は読み込まない。APIも、この住所からは渡さない。
 */
export function AccountApp() {
  return (
    <Routes>
      <Route path="/sign-in" element={<SignInPage />} />
      <Route path="/coupon" element={<CouponPage />} />
      <Route
        element={
          <Members guest={<Door>このアカウントで、Brainoidの製品を使えます。</Door>}>
            {frame}
          </Members>
        }
      >
        {/* 製品の画面からは、/accountに来ることもある。 */}
        <Route path="*" element={<AccountPage />} />
      </Route>
    </Routes>
  );
}

const frame = (me: Me) => (
  <>
    <header className="top">
      <span className="wordmark">
        <Logo product="account" />
      </span>
      <a className="button" href={notesUrl()}>
        Brainoid Notesを開く
      </a>
    </header>
    <main className="page">
      <Rescue>
        <Outlet context={me} />
      </Rescue>
    </main>
  </>
);

/** ログインの画面。 */
function Door({ children }: { children: ReactNode }) {
  const terms = getTerms();
  return (
    <main className="door">
      <title>ログイン | Brainoid Account</title>
      <h1>
        <Logo product="account" />
      </h1>
      <p>{children}</p>
      <SignInButtons />
      {terms && (
        <p className="aside">
          <TermsLinks terms={terms} />
        </p>
      )}
    </main>
  );
}

/** 製品からログインを頼まれたとき。済んだら、その製品へ戻る。 */
function SignInPage() {
  const person = usePerson();
  const { search } = useLocation();
  const [params] = useSearchParams();
  const isAsked = params.has('state');
  useEffect(() => {
    if (person) location.replace(isAsked ? `/api/login/authorize${search}` : '/');
  }, [person, isAsked, search]);
  if (person) return null;
  return (
    <Door>
      {isAsked
        ? 'ログインすると、Brainoid Notesに戻ります。'
        : 'このアカウントで、Brainoidの製品を使えます。'}
    </Door>
  );
}
