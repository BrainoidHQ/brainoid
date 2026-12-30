import {
  NAMELESS,
  type PublicConfig,
  SIGN_IN_PROVIDERS,
  type SignInProvider,
} from '@brainoid/contract';
import { useQueryClient } from '@tanstack/react-query';
import { FirebaseError, initializeApp } from 'firebase/app';
import {
  type Auth,
  browserLocalPersistence,
  browserPopupRedirectResolver,
  connectAuthEmulator,
  GithubAuthProvider,
  GoogleAuthProvider,
  getAdditionalUserInfo,
  indexedDBLocalPersistence,
  initializeAuth,
  linkWithCredential,
  linkWithPopup,
  type OAuthCredential,
  onAuthStateChanged,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type User,
  type UserCredential,
  unlink,
  updateProfile,
} from 'firebase/auth';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { authorizeWith } from './api.ts';

export const PROVIDER_NAMES: Record<SignInProvider, string> = {
  google: 'Google',
  github: 'GitHub',
};

const SERVICES = {
  google: GoogleAuthProvider,
  github: GithubAuthProvider,
};

/** ログインに使えるように、つないであるサービス。 */
interface SignInMethod {
  provider: SignInProvider;
  /** そのサービスでの、メールアドレスか名前。 */
  account: string;
}

/** ログインの状態。Brainoid Notesに登録済みかどうかは、別にサーバーへ聞く。 */
interface Session {
  /** 確かめている間はundefined、ログインしていなければnull。nameは、どのアカウントかを本人に見せる文字。 */
  account: { uid: string; name: string; photoUrl: string | null } | null | undefined;
  /** 手元の開発では、小窓の代わりにメールアドレスだけで入る。 */
  isLocal: boolean;
  /** 選べるサービス。 */
  providers: readonly SignInProvider[];
  /** そのうち、いまの人がつないであるもの。 */
  methods: readonly SignInMethod[];
  signIn(provider: SignInProvider): Promise<void>;
  signInLocally(provider: SignInProvider, email: string): Promise<void>;
  /** 取り返しのつかない操作の前に、同じ人にログインし直してもらう。 */
  signInAgain(): Promise<void>;
  /** 別のサービスでも、同じ人として入れるようにする。 */
  addMethod(provider: SignInProvider): Promise<void>;
  removeMethod(provider: SignInProvider): Promise<void>;
  signOut(): Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('AuthProviderの外で使われています');
  return session;
}

/**
 * この画面を、最初に使った人。別の人がログインしても（ほかのタブのこともある）、開き直すまで変えない。
 * 変えると、前の人が頼んでいる途中のことや、書いた分を、次の人の名前で送ってしまう。
 */
let owner: string | null = null;

function isOwner({ uid }: User): boolean {
  owner ??= uid;
  return owner === uid;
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
    return user && isOwner(user) ? user.getIdToken(forceRefresh) : null;
  });
  return auth;
}

interface AuthProviderProps {
  auth: Auth;
  isLocal: boolean;
  providers: readonly SignInProvider[];
  children: ReactNode;
}

interface Login {
  user: User;
  methods: SignInMethod[];
}

/** 同じメールアドレスの人がいて、断られたログイン。その人だとわかったら、つなぐ。 */
interface Refused {
  email: string;
  credential: OAuthCredential;
}

export function AuthProvider({ auth, isLocal, providers, children }: AuthProviderProps) {
  const [login, setLogin] = useState<Login | null | undefined>(undefined);
  const refused = useRef<Refused | null>(null);
  /** 続いているログインの操作。 */
  const entering = useRef<Promise<void>>(Promise.resolve());
  const queries = useQueryClient();

  const session = useMemo<Session>(() => {
    const user = login?.user;
    const methods = login?.methods.filter(({ provider }) => providers.includes(provider)) ?? [];

    async function enter(provider: SignInProvider, attempt: () => Promise<UserCredential>) {
      const entered = attempt().then(finish);
      entering.current = entered.catch(() => {});
      try {
        await entered;
      } catch (error) {
        refused.current = readRefused(provider, error);
        throw error;
      }
    }

    async function finish(result: UserCredential) {
      const { user: entered } = result;
      const waiting = refused.current;
      refused.current = null;
      // 別の人を選んだのなら、つながない。
      const isSame = waiting !== null && waiting.email === entered.email;
      // つなげなくても、ログインはできている。次に同じ方法で入ろうとすると、また案内が出る。
      if (isSame) await linkWithCredential(entered, waiting.credential).catch(() => {});
      // GitHubで名前を決めていない人は、GitHubのユーザー名で呼ぶ。
      const nickname = getAdditionalUserInfo(result)?.username;
      const isNameless = !entered.displayName && Boolean(nickname);
      if (isNameless) await updateProfile(entered, { displayName: nickname ?? null });
      if (isSame || isNameless) await refresh(entered);
    }

    /** つないだサービスが変わると、確かめられたメールアドレスも変わることがある。サーバーにも伝える。 */
    async function refresh(changed: User) {
      if (!isOwner(changed)) return;
      setLogin(toLogin(changed));
      await queries.invalidateQueries({ queryKey: ['session'] });
    }

    return {
      account: login && {
        uid: login.user.uid,
        name: describeAccount(login),
        photoUrl: login.user.photoURL,
      },
      isLocal,
      providers,
      methods,
      signIn: (provider) =>
        enter(provider, () =>
          signInWithPopup(auth, serviceOf(provider), browserPopupRedirectResolver),
        ),
      signInLocally: (provider, email) =>
        enter(provider, () => signInWithCredential(auth, localCredential(provider, email))),
      async signInAgain() {
        if (!user) return;
        // 直前にAPIを呼んでいるので、ここでは通信しない。間が空くと、小窓がブラウザに止められる。
        const { signInProvider } = await user.getIdTokenResult();
        const method =
          methods.find(({ provider }) => SERVICES[provider].PROVIDER_ID === signInProvider) ??
          methods[0];
        if (!method) return;
        const { provider, account } = method;
        if (isLocal) await reauthenticateWithCredential(user, localCredential(provider, account));
        else {
          const service = serviceOf(provider, account);
          await reauthenticateWithPopup(user, service, browserPopupRedirectResolver);
        }
      },
      async addMethod(provider) {
        if (!user) return;
        if (isLocal) await linkWithCredential(user, localCredential(provider, user.email ?? ''));
        else await linkWithPopup(user, serviceOf(provider), browserPopupRedirectResolver);
        await refresh(user);
      },
      async removeMethod(provider) {
        if (user) await refresh(await unlink(user, SERVICES[provider].PROVIDER_ID));
      },
      signOut: () => signOut(auth),
    };
  }, [auth, isLocal, providers, login, queries]);

  useEffect(
    () =>
      onAuthStateChanged(auth, (next) => {
        // 前の人のプロジェクトが、次の人の画面に一瞬でも出ないようにする。
        if (!next || !isOwner(next)) queries.clear();
        if (!next || isOwner(next)) {
          setLogin(next && toLogin(next));
          return;
        }
        // 画面を消し、ログインの続き（finish）を終えてから、次の人の画面として開き直す。
        setLogin(undefined);
        void entering.current.then(() => location.reload());
      }),
    [auth, queries],
  );

  return <SessionContext value={session}>{children}</SessionContext>;
}

/** userは、中身だけが書き換わる。画面が気づけるように、変わるものは写しておく。 */
function toLogin(user: User): Login {
  const methods = SIGN_IN_PROVIDERS.flatMap((provider) => {
    const info = user.providerData.find((one) => one.providerId === SERVICES[provider].PROVIDER_ID);
    return info ? [{ provider, account: info.email ?? info.displayName ?? '' }] : [];
  });
  return { user, methods };
}

function describeAccount({ user, methods }: Login): string {
  const name = user.email ?? user.displayName ?? NAMELESS;
  const [only, ...others] = methods;
  return only && only.provider !== 'google' && !others.length
    ? `${name}（${PROVIDER_NAMES[only.provider]}）`
    : name;
}

/** ログインの小窓。いつも、どのアカウントで入るかを選べるようにする。 */
function serviceOf(provider: SignInProvider, account?: string) {
  const service = new SERVICES[provider]();
  if (provider === 'google') {
    service.setCustomParameters({
      prompt: 'select_account',
      ...(account ? { login_hint: account } : {}),
    });
  }
  if (provider === 'github') service.setCustomParameters({ prompt: 'select_account' });
  return service;
}

/** 手元の代役に渡す、本人の情報。Google以外のメールアドレスは、本番と同じく、確かめられていないものにする。 */
function localCredential(provider: SignInProvider, email: string): OAuthCredential {
  const claims = JSON.stringify({
    sub: email,
    email,
    email_verified: provider === 'google',
    name: email.split('@')[0],
  });
  return SERVICES[provider].credential(claims);
}

function readRefused(provider: SignInProvider, error: unknown): Refused | null {
  if (!(error instanceof FirebaseError)) return null;
  if (error.code !== 'auth/account-exists-with-different-credential') return null;
  const credential = SERVICES[provider].credentialFromError(error);
  const email = error.customData?.email;
  return credential && typeof email === 'string' ? { credential, email } : null;
}

/** 利用者が自分で小窓を閉じただけなら、何も言わない。 */
export function describeSignInError(error: unknown): string | null {
  const code = error instanceof FirebaseError ? error.code : '';
  switch (code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
    case 'auth/user-cancelled':
      return null;
    case 'auth/popup-blocked':
      return 'ログインの小窓がブラウザに止められました。このサイトのポップアップを許可してください';
    case 'auth/user-mismatch':
      return '別のアカウントが選ばれました。いまログインしているアカウントを選んでください';
    case 'auth/account-exists-with-different-credential':
      return 'このメールアドレスでは、前に別の方法でログインしています。その方法でログインしてください。次からは、どちらでも入れます';
    case 'auth/credential-already-in-use':
    case 'auth/email-already-in-use':
      return 'このアカウントか、同じメールアドレスで、別に登録した人がいます。2人分を1つにまとめることはできません';
    case 'auth/network-request-failed':
      return 'つながりません。通信の状態を確かめて、もう一度試してください';
    default:
      return 'ログインできませんでした。もう一度試してください';
  }
}
