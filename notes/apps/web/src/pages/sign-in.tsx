import { Logo } from '@brainoid/shared-web/parts/logo.tsx';
import { TermsLinks } from '@brainoid/shared-web/parts/terms-links.tsx';
import { getTerms } from '@brainoid/shared-web/terms.ts';
import { signInUrl } from '@brainoid/shared-web/urls.ts';
import { useLocation } from 'react-router';
import { SAVE_PATH, WITHDRAWN_PATH } from '../links.ts';
import { hasLoginFailed, rememberSigningIn } from '../signing-in.ts';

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
