import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { api } from '../api.ts';
import { useMe } from '../app.tsx';
import { useSession } from '../auth.tsx';
import { Notice } from '../parts/notice.tsx';

export function AccountPage() {
  const me = useMe();
  const { signOut } = useSession();
  const queries = useQueryClient();
  const save = useMutation({
    mutationFn: api.changeUsername,
    onSuccess: async (updated) => {
      queries.setQueriesData({ queryKey: ['session'] }, updated);
      await queries.invalidateQueries({ queryKey: ['projects'] });
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save.mutate(String(new FormData(event.currentTarget).get('username')));
  }

  return (
    <>
      <title>アカウント | Brainoid Note</title>
      <h1>アカウント</h1>
      <p>
        {me.displayName}
        <small>{me.email}</small>
      </p>
      <section>
        <h2>ユーザー名</h2>
        <p>
          ほかの人と重ならない名前を、自分で決められます。本文でCtrl+iを押すと、
          <code>[[{me.username}.icon]]</code>
          が入り、自分のアイコンになります。
        </p>
        <form className="fields" onSubmit={submit}>
          <label>
            ユーザー名
            <input
              name="username"
              defaultValue={me.username}
              maxLength={30}
              required
              autoComplete="off"
              spellCheck={false}
              aria-describedby="username-help"
            />
            <small id="username-help">変えても、前の名前で書いたアイコンはそのまま出ます。</small>
          </label>
          <Notice error={save.error} />
          <button type="submit" disabled={save.isPending}>
            変更を保存
          </button>
          <span role="status">{save.isSuccess && '保存しました'}</span>
        </form>
      </section>
      <section className="leaving">
        <button type="button" className="quiet" onClick={signOut}>
          ログアウト
        </button>
      </section>
    </>
  );
}
