import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { api } from '../api.ts';
import { useSession } from '../auth.tsx';
import { projectPath } from '../links.ts';
import { Notice } from '../parts/notice.tsx';
import { AgreementNote } from '../parts/terms-links.tsx';
import { SignInButton } from './sign-in.tsx';

export function InvitePage() {
  const { hash } = useLocation();
  // ログインの小窓を挟んでも失わないよう、最初に読んだ値を持ち続ける。
  const [token] = useState(() => hash.slice(1));
  const { account, signOut } = useSession();
  const navigate = useNavigate();
  const queries = useQueryClient();

  const invite = useQuery({
    queryKey: ['invite', token],
    queryFn: () => api.previewInvite(token),
    enabled: token !== '',
  });
  const accept = useMutation({
    mutationFn: () => api.acceptInvite(token),
    onSuccess: async ({ slug }) => {
      await queries.invalidateQueries();
      navigate(projectPath(slug), { replace: true });
    },
  });

  if (!token || invite.error) {
    return (
      <main className="door">
        <h1>招待リンクを開けません</h1>
        {invite.error ? (
          <Notice error={invite.error} />
        ) : (
          <p>
            リンクの一部が欠けています。送られてきたリンクを、最後までコピーして開いてください。
          </p>
        )}
        <Link to="/">Brainoid Notesを開く</Link>
      </main>
    );
  }
  if (!invite.data || account === undefined) return null;

  return (
    <main className="door">
      <title>{`${invite.data.projectName}への招待 | Brainoid Notes`}</title>
      <h1>{invite.data.projectName}</h1>
      <p>{invite.data.invitedByName}さんが、このプロジェクトに招待しています。</p>
      {account ? (
        <>
          <button
            type="button"
            className="primary"
            disabled={accept.isPending}
            onClick={() => accept.mutate()}
          >
            参加する
          </button>
          <AgreementNote action="参加する" />
          <p className="aside">
            {account.email}で参加します。
            <button type="button" className="quiet" onClick={signOut}>
              別のアカウントにする
            </button>
          </p>
          <Notice error={accept.error} />
        </>
      ) : (
        <SignInButton />
      )}
    </main>
  );
}
