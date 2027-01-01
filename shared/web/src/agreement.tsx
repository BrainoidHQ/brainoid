import type { Me } from '@brainoid/shared-contract';
import { useMutation } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { sessionApi } from './api.ts';
import { describePerson, SignOutButton, usePerson } from './login.tsx';
import { formatDay } from './parts/format.ts';
import { Notice } from './parts/notice.tsx';
import { TermsLinks, TermsPoints } from './parts/terms-links.tsx';
import { getTerms } from './terms.ts';

interface AgreementProps {
  /**
   * もう使っている人なら、規約が新しくなったときに出す。同意しないときにどうできるかを、leavingに書く。
   * 初めての人なら、同意するまで登録しない。
   */
  leaving?: ReactNode;
  onAgreed(me: Me): void;
}

export function Agreement({ leaving, onAgreed }: AgreementProps) {
  const person = usePerson();
  const isMember = leaving !== undefined;
  const terms = getTerms();
  const agree = useMutation({
    mutationFn: (version: string) => sessionApi.agree(version),
    onSuccess: onAgreed,
  });
  const title = isMember ? '新しい利用規約への同意' : '利用規約への同意';
  return (
    <main className="door">
      <title>{`${title} | Brainoid Notes`}</title>
      <h1>{title}</h1>
      {terms ? (
        <>
          <p>
            Brainoid Notesを{isMember ? '使い続ける' : '使う'}には、
            <TermsLinks terms={terms} />
            への同意が必要です。{formatDay(terms.version)}の版です。
          </p>
          {isMember && terms.changes && <p>変わったこと：{terms.changes}</p>}
          <TermsPoints terms={terms} />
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
      {leaving}
      <p className="aside">
        {person && describePerson(person)}でログインしています。
        {!isMember && 'もう使っている人は、ログアウトして、前と同じ方法でログインしてください。'}
        <SignOutButton className="quiet" />
      </p>
    </main>
  );
}
