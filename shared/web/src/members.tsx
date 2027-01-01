import type { Me } from '@brainoid/shared-contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect } from 'react';
import { useOutletContext } from 'react-router';
import { Agreement } from './agreement.tsx';
import { ApiError, sessionApi } from './api.ts';
import { isReopening, SignOutButton, usePerson, useSignOut } from './login.tsx';
import { Notice } from './parts/notice.tsx';
import { InviteRequired, Stopped } from './refused.tsx';

/** 登録している本人。Membersの中でだけ使える。 */
export const useMe = () => useOutletContext<Me>();

interface MembersProps {
  /** ログインしていない人に見せるもの。 */
  guest: ReactNode;
  /** まだ登録していない人に見せるものの囲み。 */
  outside?: (shown: ReactNode) => ReactNode;
  /** setMeは、本人の情報が変わったときに呼ぶ。 */
  children: (me: Me, setMe: (me: Me) => void) => ReactNode;
}

/** ログインと登録が済んだ人だけを中へ通す。 */
export function Members({ guest, outside = (shown) => shown, children }: MembersProps) {
  const person = usePerson();
  const queries = useQueryClient();
  const { mutate: signOut } = useSignOut();
  const session = useQuery({
    queryKey: ['session', person?.uid],
    queryFn: sessionApi.openSession,
    enabled: person !== null,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const code = session.error instanceof ApiError ? session.error.code : null;

  // ログインしてから時間がたった人を、開いただけで登録してしまわない。ログインの画面からやり直してもらう。
  const isStale = code === 'stale_sign_in';
  useEffect(() => {
    if (isStale) signOut();
  }, [isStale, signOut]);

  if (isStale || isReopening()) return null;
  if (!person) return guest;
  const setMe = (me: Me) => queries.setQueryData(['session', person.uid], me);
  if (code === 'invite_required') return outside(<InviteRequired />);
  // 使っている途中で止められたときも、開いていた画面の代わりに見せる。
  if (code === 'account_disabled') return <Stopped message={session.error?.message ?? ''} />;
  if (code === 'terms_required') return outside(<Agreement onAgreed={setMe} />);
  if (session.error && !session.data) {
    return (
      <main className="page">
        <Notice error={session.error} onRetry={() => session.refetch()} />
        <SignOutButton className="quiet" />
      </main>
    );
  }
  return session.data ? children(session.data, setMe) : null;
}
