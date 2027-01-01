import { SIGN_IN_PROVIDERS } from '@brainoid/contract';
import { type FormEvent, type ReactNode, useState } from 'react';
import { useLocation } from 'react-router';
import { describeSignInError, PROVIDER_NAMES, useSession } from '../auth.tsx';
import { getContactEmail } from '../contact.ts';
import { SAVE_PATH } from '../links.ts';
import { ContactLink } from '../parts/contact-link.tsx';
import { Logo } from '../parts/logo.tsx';
import { TermsLinks } from '../parts/terms-links.tsx';
import { getTerms } from '../terms.ts';

/** 退会し終えて、ログインの画面に戻るときに添える印。 */
export const WITHDRAWN = 'withdrawn';
/** 一般公開したノートを読んでいて、ログインを選んだときに添える印。同じURLのまま、ログインの画面になる。 */
export const SIGNING_IN = 'signing-in';

export function SignIn() {
  const { pathname, state } = useLocation();
  // 非公開なのか、もとからないのかは、画面も知らない。
  const isClosed = pathname.startsWith('/projects/') && state !== SIGNING_IN;
  const terms = getTerms();
  return (
    <main className="door">
      <h1>
        <Logo />
      </h1>
      {state === WITHDRAWN ? (
        <p role="status">退会しました。使っていただき、ありがとうございました。</p>
      ) : isClosed ? (
        <p>このURLは、公開されていません。参加している人は、ログインすると開けます。</p>
      ) : pathname === SAVE_PATH ? (
        <p>ログインすると、このまま、Web記事の保存を続けられます。</p>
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
  const { isLocal, providers, signIn, signInLocally } = useSession();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function attempt(enter: () => Promise<void>) {
    setPending(true);
    setMessage(null);
    try {
      await enter();
    } catch (error) {
      setMessage(describeSignInError(error));
    } finally {
      setPending(false);
    }
  }

  function submitLocal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const provider = SIGN_IN_PROVIDERS.find((one) => one === form.get('provider')) ?? 'google';
    void attempt(() => signInLocally(provider, String(form.get('email'))));
  }

  let entrance: ReactNode = (
    <div className="entrances">
      {providers.map((provider, index) => (
        <button
          key={provider}
          type="button"
          className={index === 0 ? 'primary' : undefined}
          disabled={pending}
          onClick={() => attempt(() => signIn(provider))}
        >
          {PROVIDER_NAMES[provider]}でログイン
        </button>
      ))}
    </div>
  );
  if (isLocal) {
    entrance = (
      <form className="inline" onSubmit={submitLocal}>
        <label>
          開発用のメールアドレス
          <input name="email" type="email" defaultValue="you@example.com" required />
        </label>
        {providers.length > 1 && (
          <label>
            サービス
            <select name="provider">
              {providers.map((provider) => (
                <option key={provider} value={provider}>
                  {PROVIDER_NAMES[provider]}
                </option>
              ))}
            </select>
          </label>
        )}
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
  const { account, providers, signOut } = useSession();
  return (
    <main className="door">
      <h1>招待が必要です</h1>
      <p>
        {account?.name}
        は、まだ招待されていません。いまは招待された人だけが使えます。使っている人から招待かクーポンのリンクを送ってもらい、開いてください。
      </p>
      {providers.length > 1 && <p>もう使っている人は、前と同じ方法でログインし直してください。</p>}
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
