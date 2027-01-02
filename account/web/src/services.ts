import type { SignInServices } from '@brainoid/account-contract';
import { type Person, SIGN_IN_PROVIDERS, type SignInProvider } from '@brainoid/shared-contract';
import { Explained } from '@brainoid/shared-web/api.ts';
import { announceLogin } from '@brainoid/shared-web/login.tsx';
import { FirebaseError, initializeApp } from 'firebase/app';
import {
  browserPopupRedirectResolver,
  connectAuthEmulator,
  GithubAuthProvider,
  GoogleAuthProvider,
  getAdditionalUserInfo,
  initializeAuth,
  inMemoryPersistence,
  linkWithCredential,
  linkWithPopup,
  type OAuthCredential,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type User,
  type UserCredential,
  unlink,
  updateProfile,
} from 'firebase/auth';
import { accountApi } from './api.ts';

/**
 * ログインに使うサービス（GoogleやGitHub）とのやり取り。Identity Platformを通す。
 *
 * ここで覚えておくのは、画面を開いている間だけ。ログインそのものは、サーバーがcookieで覚える。
 * 画面に長く使える鍵を置かないので、盗まれるものがない。
 */

const SERVICES = {
  google: GoogleAuthProvider,
  github: GithubAuthProvider,
};

/** ログインに使えるように、つないであるサービス。 */
export interface SignInMethod {
  provider: SignInProvider;
  /** そのサービスでの、メールアドレスか名前。 */
  account: string;
}

/** 同じメールアドレスの人がいて、断られたログイン。その人だとわかったら、つなぐ。 */
interface Refused {
  email: string;
  credential: OAuthCredential;
}

type Services = ReturnType<typeof createServices>;
let services: Services;

/** 使えるサービスは、起動したときに受け取る。 */
export function connectServices(config: SignInServices): void {
  services = createServices(config);
}
export const getServices = () => services;

function createServices(config: SignInServices) {
  const { apiKey, authDomain, projectId, emulatorUrl, providers } = config;
  const auth = initializeAuth(initializeApp({ apiKey, authDomain, projectId }), {
    persistence: inMemoryPersistence,
  });
  auth.languageCode = 'ja';
  if (emulatorUrl) connectAuthEmulator(auth, emulatorUrl, { disableWarnings: true });
  let refused: Refused | null = null;

  /** サービスでログインする。同じ人だとわかっていれば、断られていた別のサービスも、ここでつなぐ。 */
  async function enter(provider: SignInProvider, attempt: () => Promise<UserCredential>) {
    try {
      const result = await attempt();
      const { user } = result;
      const waiting = refused;
      refused = null;
      // 別の人を選んだのなら、つながない。
      const isSame = waiting !== null && waiting.email === user.email;
      // つなげなくても、ログインはできている。次に同じ方法で入ろうとすると、また案内が出る。
      if (isSame) await linkWithCredential(user, waiting.credential).catch(() => {});
      // GitHubで名前を決めていない人は、GitHubのユーザー名で呼ぶ。
      const nickname = getAdditionalUserInfo(result)?.username;
      const isNameless = !user.displayName && Boolean(nickname);
      if (isNameless) await updateProfile(user, { displayName: nickname ?? null });
      // つなぐと、確かめられたメールアドレスも変わることがある。
      return await user.getIdToken(isSame || isNameless);
    } catch (error) {
      refused = readRefused(provider, error) ?? refused;
      throw explain(error);
    }
  }

  async function start(provider: SignInProvider, attempt: () => Promise<UserCredential>) {
    await accountApi.signIn(await enter(provider, attempt));
    await announceLogin();
  }

  /** ログインの方法を変えたあと、確かめられたメールアドレスなどを、サーバーに伝える。 */
  async function change(person: Person, attempt: (user: User) => Promise<unknown>) {
    const user = auth.currentUser;
    if (user?.uid !== person.uid) throw new Explained('もう一度ログインしてください');
    await attempt(user).catch((error: unknown) => {
      throw explain(error);
    });
    await accountApi.signInAgain(await user.getIdToken(true));
    await announceLogin();
  }

  return {
    providers,
    /** 手元の開発では、小窓の代わりにメールアドレスだけで入る。 */
    isLocal: emulatorUrl !== null,
    signIn: (provider: SignInProvider) => start(provider, () => openWindow(provider)),
    signInLocally(provider: SignInProvider, email: string) {
      localStorage.setItem(LOCAL_EMAIL, email);
      return start(provider, () => signInWithCredential(auth, localCredential(provider, email)));
    },
    /** 取り返しのつかない操作の前に、同じ人にログインし直してもらう。違う人なら、サーバーが断る。 */
    async signInAgain({ provider, email }: Person) {
      try {
        const token = await enter(provider, () =>
          emulatorUrl
            ? signInWithCredential(
                auth,
                localCredential(provider, localStorage.getItem(LOCAL_EMAIL) ?? ''),
              )
            : openWindow(provider, email),
        );
        await accountApi.signInAgain(token);
      } catch (error) {
        await signOut(auth);
        throw error;
      }
      await announceLogin();
    },
    /** つないであるサービス。この画面を開いてからログインしていなければ、まだわからないのでnull。 */
    methodsOf({ uid }: Person): SignInMethod[] | null {
      const user = auth.currentUser;
      return user?.uid === uid
        ? readMethods(user).filter(({ provider }) => providers.includes(provider))
        : null;
    },
    /** 別のサービスでも、同じ人として入れるようにする。 */
    addMethod: (person: Person, provider: SignInProvider) =>
      change(person, (user) =>
        emulatorUrl
          ? linkWithCredential(user, localCredential(provider, user.email ?? ''))
          : linkWithPopup(user, serviceOf(provider), browserPopupRedirectResolver),
      ),
    removeMethod: (person: Person, provider: SignInProvider) =>
      change(person, (user) => unlink(user, SERVICES[provider].PROVIDER_ID)),
  };

  function openWindow(provider: SignInProvider, account?: string | null) {
    return signInWithPopup(auth, serviceOf(provider, account), browserPopupRedirectResolver);
  }
}

const readMethods = ({ providerData }: User): SignInMethod[] =>
  SIGN_IN_PROVIDERS.flatMap((provider) => {
    const info = providerData.find((one) => one.providerId === SERVICES[provider].PROVIDER_ID);
    return info ? [{ provider, account: info.email ?? info.displayName ?? '' }] : [];
  });

/** ログインの小窓。いつも、どのアカウントで入るかを選べるようにする。 */
function serviceOf(provider: SignInProvider, account?: string | null) {
  const service = new SERVICES[provider]();
  service.setCustomParameters({
    prompt: 'select_account',
    ...(provider === 'google' && account ? { login_hint: account } : {}),
  });
  return service;
}

/** 手元の開発で、最後に入ったメールアドレス。小窓がないので、ログインし直すときに、これを使う。 */
const LOCAL_EMAIL = 'brainoid-local-email';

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

/** サービスでの失敗を、画面に出せる文章にする。 */
const explain = (error: unknown): unknown =>
  error instanceof FirebaseError ? new Explained(describe(error)) : error;

function describe({ code }: FirebaseError): string {
  switch (code) {
    // 自分で小窓を閉じただけなら、何も言わない。
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
    case 'auth/user-cancelled':
      return '';
    case 'auth/popup-blocked':
      return 'ログイン用のウィンドウがブラウザにブロックされました。このサイトのポップアップを許可してください';
    case 'auth/account-exists-with-different-credential':
      return 'このメールアドレスは、以前に別の方法でログインしたことがあります。その方法でログインしてください。次回からは、どちらの方法でもログインできます';
    case 'auth/credential-already-in-use':
    case 'auth/email-already-in-use':
      return 'このアカウント、または同じメールアドレスが、すでに別のBrainoidアカウントとして登録されています。2つのアカウントを1つにまとめることはできません';
    case 'auth/network-request-failed':
      return '接続できません。通信状態を確認して、もう一度試してください';
    default:
      return 'ログインできませんでした。もう一度試してください';
  }
}
