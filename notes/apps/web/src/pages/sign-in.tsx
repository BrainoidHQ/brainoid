import { type FormEvent, type ReactNode, useState } from 'react';
import { useLocation } from 'react-router';
import { describeSignInError, useSession } from '../auth.tsx';
import { getContactEmail } from '../contact.ts';
import { ContactLink } from '../parts/contact-link.tsx';
import { Logo } from '../parts/logo.tsx';
import { TermsLinks } from '../parts/terms-links.tsx';
import { getTerms } from '../terms.ts';

/** 退会し終えて、ログインの画面に戻るときに添える印。 */
export const WITHDRAWN = 'withdrawn';

export function SignIn() {
  const hasWithdrawn = useLocation().state === WITHDRAWN;
  const terms = getTerms();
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
      {terms && (
        <p className="aside">
          <TermsLinks terms={terms} />
        </p>
      )}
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

/** 運営する人が、利用を止めた人に見せる。messageには、止めた理由も入っている。 */
export function Stopped({ message }: { message: string }) {
  const { signOut } = useSession();
  const contact = getContactEmail();
  return (
    <main className="door">
      <h1>利用が止められています</h1>
      <p className="reason">{message}</p>
      <p>
        これまでに書いたものは、消えずに残っています。
        {contact && (
          <>
            心当たりがないときや、書いたものを取り出したいときは、
            <ContactLink email={contact} about="Brainoid Notesの利用が止められたことについて" />
            へ連絡してください。
          </>
        )}
      </p>
      <button type="button" onClick={signOut}>
        ログアウト
      </button>
    </main>
  );
}
