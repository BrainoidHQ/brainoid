import type { PublicConfig } from '@brainoid/contract';
import { useQueryClient } from '@tanstack/react-query';
import { FirebaseError, initializeApp } from 'firebase/app';
import {
  type Auth,
  browserLocalPersistence,
  browserPopupRedirectResolver,
  connectAuthEmulator,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  initializeAuth,
  onAuthStateChanged,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { authorizeWith } from './api.ts';

/** ログインの状態。Brainoid Notesに登録済みかどうかは、別にサーバーへ聞く。 */
interface Session {
  /** 確かめている間はundefined、ログインしていなければnull。 */
  account: { uid: string; email: string } | null | undefined;
  /** 手元の開発では、小窓の代わりにメールアドレスだけで入る。 */
  isLocal: boolean;
  signInWithGoogle(): Promise<void>;
  signInLocally(email: string): Promise<void>;
  /** 取り返しのつかない操作の前に、同じ人にログインし直してもらう。 */
  signInAgain(): Promise<void>;
  signOut(): Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('AuthProviderの外で使われています');
  return session;
}

export function connectAuth(config: PublicConfig['auth']): Auth {
  const { apiKey, authDomain, projectId, emulatorUrl } = config;
  const auth = initializeAuth(initializeApp({ apiKey, authDomain, projectId }), {
    persistence: [indexedDBLocalPersistence, browserLocalPersistence],
  });
  auth.languageCode = 'ja';
  if (emulatorUrl) connectAuthEmulator(auth, emulatorUrl, { disableWarnings: true });
  authorizeWith(async (forceRefresh) => {
    await auth.authStateReady();
    const user = auth.currentUser;
    return user && { uid: user.uid, token: await user.getIdToken(forceRefresh) };
  });
  return auth;
}

interface AuthProviderProps {
  auth: Auth;
  isLocal: boolean;
  children: ReactNode;
}

export function AuthProvider({ auth, isLocal, children }: AuthProviderProps) {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const queries = useQueryClient();

  useEffect(
    () =>
      onAuthStateChanged(auth, (next) => {
        // 前の人のプロジェクトが、次の人の画面に一瞬でも出ないようにする。
        if (!next) queries.clear();
        setUser(next);
      }),
    [auth, queries],
  );

  const session = useMemo<Session>(
    () => ({
      account: user && { uid: user.uid, email: user.email ?? '' },
      isLocal,
      async signInWithGoogle() {
        await signInWithPopup(auth, google(), browserPopupRedirectResolver);
      },
      async signInLocally(email) {
        await signInWithCredential(auth, localCredential(email));
      },
      async signInAgain() {
        if (!user) return;
        const email = user.email ?? '';
        if (isLocal) await reauthenticateWithCredential(user, localCredential(email));
        else await reauthenticateWithPopup(user, google(email), browserPopupRedirectResolver);
      },
      signOut: () => signOut(auth),
    }),
    [auth, isLocal, user],
  );
  return <SessionContext value={session}>{children}</SessionContext>;
}

function google(email?: string): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({
    prompt: 'select_account',
    ...(email ? { login_hint: email } : {}),
  });
  return provider;
}

function localCredential(email: string) {
  const claims = { sub: email, email, email_verified: true, name: email.split('@')[0] };
  return GoogleAuthProvider.credential(JSON.stringify(claims));
}

/** 利用者が自分で小窓を閉じただけなら、何も言わない。 */
export function describeSignInError(error: unknown): string | null {
  const code = error instanceof FirebaseError ? error.code : '';
  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return null;
    case 'auth/popup-blocked':
      return 'ログインの小窓がブラウザに止められました。このサイトのポップアップを許可してください';
    case 'auth/user-mismatch':
      return '別のアカウントが選ばれました。いまログインしているアカウントを選んでください';
    case 'auth/network-request-failed':
      return 'つながりません。通信の状態を確かめて、もう一度試してください';
    default:
      return 'ログインできませんでした。もう一度試してください';
  }
}
