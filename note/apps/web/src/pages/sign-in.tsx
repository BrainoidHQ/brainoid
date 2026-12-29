import { type FormEvent, type ReactNode, useState } from 'react';
import { useLocation } from 'react-router';
import { describeSignInError, useSession } from '../auth.tsx';
import { Logo } from '../parts/logo.tsx';

/** 退会し終えて、ログインの画面に戻るときに添える印。 */
export const WITHDRAWN = 'withdrawn';

export function SignIn() {
  const hasWithdrawn = useLocation().state === WITHDRAWN;
  return (
    <main className="door">
      <h1>
        <Logo />
      </h1>
      {hasWithdrawn ? (
        <p role="status">退会しました。使っていただき、ありがとうございました。</p>
      ) : (
        <p>書いて、つなげて、話せるノート。</p>
      )}
      <SignInButton />
    </main>
  );
}

/** ログインの入口。招待を受ける画面でも同じものを使う。 */
export function SignInButton() {
  const { isLocal, signInWithGoogle, signInLocally } = useSession();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function attempt(signIn: () => Promise<void>) {
    setPending(true);
    setMessage(null);
    try {
      await signIn();
    } catch (error) {
      setMessage(describeSignInError(error));
    } finally {
      setPending(false);
    }
  }

  function submitLocal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get('email'));
    void attempt(() => signInLocally(email));
  }

  let entrance: ReactNode = (
    <button
      type="button"
      className="primary"
      disabled={pending}
      onClick={() => attempt(signInWithGoogle)}
    >
      Googleでログイン
    </button>
  );
  if (isLocal) {
    entrance = (
      <form className="inline" onSubmit={submitLocal}>
        <label>
          開発用のメールアドレス
          <input name="email" type="email" defaultValue="you@example.com" required />
        </label>
        <button type="submit" className="primary" disabled={pending}>
          ログイン
        </button>
      </form>
    );
  }

  return (
    <>
      {entrance}
      {message && (
        <p className="notice" role="alert">
          {message}
        </p>
      )}
    </>
  );
}

export function InviteRequired() {
  const { account, signOut } = useSession();
  return (
    <main className="door">
      <h1>招待が必要です</h1>
      <p>
        {account?.email}
        は、まだ招待されていません。いまは招待された人だけが使えます。使っている人から招待かクーポンのリンクを送ってもらい、開いてください。
      </p>
      <button type="button" onClick={signOut}>
        別のアカウントでログイン
      </button>
    </main>
  );
}
