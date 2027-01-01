import { useLocation } from 'react-router';
import { getContactEmail } from '../contact.ts';
import { SAVE_PATH, WITHDRAWN_PATH } from '../links.ts';
import { describePerson, SignOutButton, usePerson } from '../login.tsx';
import { ContactLink } from '../parts/contact-link.tsx';
import { Logo } from '../parts/logo.tsx';
import { TermsLinks } from '../parts/terms-links.tsx';
import { hasLoginFailed, rememberSigningIn } from '../signing-in.ts';
import { getTerms } from '../terms.ts';
import { signInUrl } from '../urls.ts';

/** ログインしていない人が、紹介のほかの画面を開いたときに見せる。 */
export function SignIn() {
  const { pathname } = useLocation();
  const terms = getTerms();
  return (
    <main className="door">
      <h1>
        <Logo />
      </h1>
      {pathname === WITHDRAWN_PATH ? (
        <p role="status">退会しました。使っていただき、ありがとうございました。</p>
      ) : pathname.startsWith('/projects/') ? (
        // 非公開なのか、もとからないのかは、画面も知らない。
        <p>このURLは、公開されていません。参加している人は、ログインすると開けます。</p>
      ) : pathname === SAVE_PATH ? (
        <p>ログインすると、このまま、Web記事の保存を続けられます。</p>
      ) : (
        <p>書いて、つなげて、話せるノート。</p>
      )}
      <SignInLink className="button primary" />
      {terms && (
        <p className="aside">
          <TermsLinks terms={terms} />
        </p>
      )}
    </main>
  );
}

interface SignInLinkProps {
  className: string;
  /** 戻ってきたときにも要る、URLの#より後ろ。 */
  hash?: string;
}

/** ログインの入口。ログインの画面はAccountにあり、済むと、このページに戻ってくる。 */
export function SignInLink({ className, hash = '' }: SignInLinkProps) {
  const { pathname, search } = useLocation();
  const path = pathname === WITHDRAWN_PATH ? '/' : pathname + search;
  return (
    <>
      <a
        className={className}
        href={signInUrl(path)}
        onClick={() => rememberSigningIn(path + hash)}
      >
        ログイン
      </a>
      {hasLoginFailed && (
        <p className="notice" role="alert">
          ログインを終えられませんでした。もう一度試してください
        </p>
      )}
    </>
  );
}

export function InviteRequired() {
  const person = usePerson();
  return (
    <main className="door">
      <h1>招待が必要です</h1>
      <p>
        {person && describePerson(person)}
        は、まだ招待されていません。いまは招待された人だけが使えます。使っている人から招待かクーポンのリンクを送ってもらい、開いてください。
      </p>
      <p>もう使っている人は、前と同じ方法でログインし直してください。</p>
      <SignOutButton>別のアカウントでログイン</SignOutButton>
    </main>
  );
}

/** 運営する人が、利用を止めた人に見せる。messageには、止めた理由も入っている。 */
export function Stopped({ message }: { message: string }) {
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
      <SignOutButton />
    </main>
  );
}
