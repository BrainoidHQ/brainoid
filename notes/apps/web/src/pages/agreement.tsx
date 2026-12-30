import type { Me } from '@brainoid/contract';
import { useMutation } from '@tanstack/react-query';
import { api } from '../api.ts';
import { useSession } from '../auth.tsx';
import { formatDay } from '../parts/format.ts';
import { Notice } from '../parts/notice.tsx';
import { TermsLinks } from '../parts/terms-links.tsx';
import { getTerms } from '../terms.ts';

/** 使い始める前と、規約が変わったあとに、1度だけ出す。同意するまで、登録しない。 */
export function Agreement({ onAgreed }: { onAgreed: (me: Me) => void }) {
  const { account, signOut } = useSession();
  const terms = getTerms();
  const agree = useMutation({
    mutationFn: (version: string) => api.agree(version),
    onSuccess: onAgreed,
  });
  return (
    <main className="door">
      <title>利用規約への同意 | Brainoid Notes</title>
      <h1>利用規約への同意</h1>
      {terms ? (
        <>
          <p>
            Brainoid Notesを使うには、
            <TermsLinks terms={terms} />
            への同意が必要です。{formatDay(terms.version)}の版です。
          </p>
          <button
            type="button"
            className="primary"
            disabled={agree.isPending}
            onClick={() => agree.mutate(terms.version)}
          >
            同意して使う
          </button>
          <Notice error={agree.error} />
        </>
      ) : (
        // 開いている間に、サーバーが規約を持つようになった。
        <p>画面を読み込み直して、利用規約を確かめてください。</p>
      )}
      <p className="aside">
        {account?.email}でログインしています。
        <button type="button" className="quiet" onClick={signOut}>
          ログアウト
        </button>
      </p>
    </main>
  );
}
