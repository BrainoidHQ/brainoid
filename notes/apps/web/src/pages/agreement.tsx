import type { Me } from '@brainoid/contract';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, matchPath } from 'react-router';
import { api } from '../api.ts';
import { useSession } from '../auth.tsx';
import { settingsPath } from '../links.ts';
import { formatDay } from '../parts/format.ts';
import { Notice } from '../parts/notice.tsx';
import { TermsLinks, TermsPoints } from '../parts/terms-links.tsx';
import { getTerms } from '../terms.ts';

/** 新しい規約に同意しなくても開ける画面。書き出し、所有者の交代、退会ができる。 */
const LEAVING = ['/account', '/projects/:slug/settings'];
export const isLeaving = (pathname: string) => LEAVING.some((path) => matchPath(path, pathname));

interface AgreementProps {
  /** もう使っている人なら、規約が新しくなったときに出す。初めての人なら、同意するまで登録しない。 */
  isMember: boolean;
  onAgreed(me: Me): void;
}

export function Agreement({ isMember, onAgreed }: AgreementProps) {
  const { account, providers, signOut } = useSession();
  const terms = getTerms();
  const agree = useMutation({
    mutationFn: (version: string) => api.agree(version),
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
      {isMember && <Leaving />}
      <p className="aside">
        {account?.name}でログインしています。
        {!isMember &&
          providers.length > 1 &&
          'もう使っている人は、ログアウトして、前と同じ方法でログインしてください。'}
        <button type="button" className="quiet" onClick={signOut}>
          ログアウト
        </button>
      </p>
    </main>
  );
}

/** 同意しない人が、書いたものを持って出られるようにする。 */
function Leaving() {
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.listProjects });
  const active = projects.data?.filter((project) => !project.purgeAt) ?? [];
  return (
    <div className="aside">
      <p>
        同意しないときは、<Link to="/account">アカウントの画面</Link>から退会できます。
        {active.length > 0 && 'ノートは、先に、プロジェクトの設定から書き出せます。'}
      </p>
      {active.length > 0 && (
        <ul className="points">
          {active.map(({ id, slug, name }) => (
            <li key={id}>
              <Link to={settingsPath(slug)}>「{name}」の設定</Link>
            </li>
          ))}
        </ul>
      )}
      <Notice error={projects.error} onRetry={() => projects.refetch()} />
    </div>
  );
}
