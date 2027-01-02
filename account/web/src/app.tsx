import type { Service } from '@brainoid/account/contract';
import type { Me } from '@brainoid/shared-contract';
import { usePerson } from '@brainoid/shared-web/login.tsx';
import { Members } from '@brainoid/shared-web/members.tsx';
import { Logo } from '@brainoid/shared-web/parts/logo.tsx';
import { Rescue } from '@brainoid/shared-web/parts/rescue.tsx';
import { TermsLinks } from '@brainoid/shared-web/parts/terms-links.tsx';
import { getTerms } from '@brainoid/shared-web/terms.ts';
import { notesUrl } from '@brainoid/shared-web/urls.ts';
import { type ReactNode, useEffect } from 'react';
import { Outlet, Route, Routes, useLocation, useSearchParams } from 'react-router';
import { ConnectPage } from './connect.tsx';
import { CouponPage } from './coupon.tsx';
import { AccountPage } from './page.tsx';
import { SignInButtons } from './sign-in-buttons.tsx';

/**
 * Brainoid Account。どの製品でも同じ、ログインと、本人のこと、AIの残高を扱う。
 * ノートなど、製品の中身は読み込まない。APIも、このアドレスからは渡さない。
 */
export function AccountApp() {
  return (
    <Routes>
      <Route path="/sign-in" element={<SignInPage />} />
      <Route path="/coupon" element={<CouponPage />} />
      <Route
        path="/connect"
        element={
          <Members guest={<Door>ログインすると、アプリとの連携を許可する画面に進みます。</Door>}>
            {() => <ConnectPage />}
          </Members>
        }
      />
      <Route
        element={
          <Members guest={<Door>1つのアカウントで、Brainoidのすべての製品を利用できます。</Door>}>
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

const SERVICES: Record<Service, string> = { notes: 'Brainoid Notes', drive: 'Brainoid Drive' };

/** 製品からログインを頼まれたとき。済んだら、その製品へ戻る。 */
function SignInPage() {
  const person = usePerson();
  const { search } = useLocation();
  const [params] = useSearchParams();
  const isAsked = params.has('state');
  const service = SERVICES[params.get('product') as Service] ?? '元の画面';
  useEffect(() => {
    if (person) location.replace(isAsked ? `/api/login/authorize${search}` : '/');
  }, [person, isAsked, search]);
  if (person) return null;
  return (
    <Door>
      {isAsked
        ? `ログインすると、${service}に戻ります。`
        : '1つのアカウントで、Brainoidのすべての製品を利用できます。'}
    </Door>
  );
}
