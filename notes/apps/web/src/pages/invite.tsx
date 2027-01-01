import { describePerson, SignOutButton, usePerson } from '@brainoid/shared-web/login.tsx';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { AgreementNote } from '@brainoid/shared-web/parts/terms-links.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { api } from '../api.ts';
import { projectPath } from '../links.ts';
import { SignInLink } from './sign-in.tsx';

export function InvitePage() {
  const { hash } = useLocation();
  const [token] = useState(() => hash.slice(1));
  const person = usePerson();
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
  if (!invite.data) return null;

  return (
    <main className="door">
      <title>{`${invite.data.projectName}への招待 | Brainoid Notes`}</title>
      <h1>{invite.data.projectName}</h1>
      <p>{invite.data.invitedByName}さんが、このプロジェクトに招待しています。</p>
      {person ? (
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
            {describePerson(person)}で参加します。
            <SignOutButton className="quiet">別のアカウントにする</SignOutButton>
          </p>
          <Notice error={accept.error} />
        </>
      ) : (
        <SignInLink className="button primary" hash={`#${token}`} />
      )}
    </main>
  );
}
