import type { Me } from '@brainoid/shared-contract';
import { serverHasAi, usesBalance } from '@brainoid/shared-web/ai.ts';
import { SignOutButton, usePerson } from '@brainoid/shared-web/login.tsx';
import { useMe } from '@brainoid/shared-web/members.tsx';
import { formatDay } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { TermsLinks } from '@brainoid/shared-web/parts/terms-links.tsx';
import { NextTerms } from '@brainoid/shared-web/parts/terms-notice.tsx';
import { getPlus } from '@brainoid/shared-web/plus.ts';
import { getNextTerms, getTerms } from '@brainoid/shared-web/terms.ts';
import { notesUrl } from '@brainoid/shared-web/urls.ts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { accountApi } from './api.ts';
import { BalanceSection } from './balance.tsx';
import { Connections } from './connections.tsx';
import { CouponEntry } from './coupon-entry.tsx';
import { Devices } from './devices.tsx';
import { useReturned } from './payments.tsx';
import { PlusSection } from './plus.tsx';
import { SignInMethods } from './sign-in-methods.tsx';
import { Withdrawal } from './withdrawal.tsx';

/** 本人のこと。どの製品でも同じものを使う。 */
export function AccountPage() {
  const me = useMe();
  const terms = getTerms();
  const nextTerms = getNextTerms();
  const returned = useReturned();
  return (
    <>
      <title>アカウント | Brainoid Account</title>
      <h1>アカウント</h1>
      <p>
        {me.displayName}
        {me.email && <small>{me.email}</small>}
      </p>
      {me.mustAgree && (
        <p className="notice calm">
          新しい利用規約にまだ同意していません。
          <a href={notesUrl()}>同意画面へ</a>
        </p>
      )}
      <Profile />
      <Username />
      <SignInMethods />
      <Devices />
      <Connections />
      {getPlus() && <PlusSection returned={returned} />}
      {serverHasAi() && <BalanceSection returned={returned} />}
      {(getPlus() || usesBalance()) && <CouponEntry />}
      <section className="leaving">
        <SignOutButton className="quiet" />
        <Withdrawal />
      </section>
      {terms && (
        <section>
          <h2>規約</h2>
          <p>
            <TermsLinks terms={terms} />（{formatDay(terms.version)}版）
          </p>
          {nextTerms && <NextTerms terms={nextTerms} />}
        </section>
      )}
    </>
  );
}

function useSaving<T>(save: (input: T) => Promise<Me>) {
  const queries = useQueryClient();
  return useMutation({
    mutationFn: save,
    onSuccess: (updated) => queries.setQueriesData({ queryKey: ['session'] }, updated),
  });
}

/** 名前と写真。最初は、ログインに使ったサービスのものが入っている。 */
function Profile() {
  const me = useMe();
  const person = usePerson();
  const save = useSaving(accountApi.updateProfile);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    save.mutate({
      displayName: String(form.get('displayName')),
      usesPhoto: form.get('usesPhoto') !== null,
    });
  }

  return (
    <section>
      <h2>名前と写真</h2>
      <p>
        同じプロジェクトの参加者に表示されます。変更すると、過去のノートの履歴に表示される名前も変わります。
      </p>
      <form className="fields" onSubmit={submit}>
        <label>
          名前
          <input
            name="displayName"
            defaultValue={me.displayName}
            maxLength={50}
            required
            autoComplete="name"
          />
        </label>
        {person?.photoUrl && (
          <label className="check">
            <input name="usesPhoto" type="checkbox" defaultChecked={me.photoUrl !== null} />
            <img className="avatar" src={person.photoUrl} alt="" referrerPolicy="no-referrer" />
            この写真を使う
          </label>
        )}
        <Notice error={save.error} />
        <button type="submit" disabled={save.isPending}>
          名前と写真を保存
        </button>
        <span role="status">{save.isSuccess && '名前と写真を保存しました'}</span>
      </form>
    </section>
  );
}

function Username() {
  const me = useMe();
  const save = useSaving(accountApi.changeUsername);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save.mutate(String(new FormData(event.currentTarget).get('username')));
  }

  return (
    <section>
      <h2>ユーザー名</h2>
      <p>
        ほかの人と重複しない名前を自由に設定できます。初期設定は仮の名前です。Brainoid
        Notesの本文でCtrl+iを押すと、
        <code>[[{me.username}.icon]]</code>
        が入力され、自分のアイコンとして表示されます。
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
          <small id="username-help">
            変更しても、以前の名前で入力したアイコンはそのまま表示されます。以前の名前は参加者に表示されます。
          </small>
        </label>
        <Notice error={save.error} />
        <button type="submit" disabled={save.isPending}>
          変更を保存
        </button>
        <span role="status">{save.isSuccess && '保存しました'}</span>
      </form>
    </section>
  );
}
