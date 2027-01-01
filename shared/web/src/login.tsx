import type { Person, SignInProvider } from '@brainoid/account/contract';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useSyncExternalStore } from 'react';
import { onSignedOut, sessionApi, speakAs } from './api.ts';

/**
 * ログインしている人。ログインの画面はAccountにだけあり、ここでは、cookieがだれのものかを聞くだけ。
 * cookieは、画面のプログラムからは読めない。
 */

export const PROVIDER_NAMES: Record<SignInProvider, string> = {
  google: 'Google',
  github: 'GitHub',
};

/** ログアウトしていればnull。 */
let person: Person | null = null;
/**
 * この画面を、最初に使った人。別の人がログインしても（ほかのタブのこともある）、開き直すまで変えない。
 * 変えると、前の人が頼んでいる途中のことや、書いた分を、次の人の名前で送ってしまう。
 */
let owner: string | null = null;
let isLeaving = false;
let onChange = () => {};
const watchers = new Set<() => void>();
const otherTabs = new BroadcastChannel('brainoid-login');

function adopt(next: Person | null): void {
  if (isLeaving) return;
  owner ??= next?.uid ?? null;
  if (next && next.uid !== owner) {
    // 画面を消してから、次の人の画面として開き直す。
    isLeaving = true;
    next = null;
    location.reload();
  }
  const isChanged = next?.uid !== person?.uid;
  person = next;
  speakAs(next?.uid ?? null);
  // 前の人のプロジェクトが、次の人の画面に一瞬でも出ないようにする。
  if (isChanged) onChange();
  for (const notify of watchers) notify();
}

/** ほかのタブでログアウトしたか、入れ替わったかを確かめる。つながらなければ、いまのまま続ける。 */
export async function checkLogin(): Promise<void> {
  const state = await sessionApi.getLogin().catch(() => null);
  if (state) adopt(state.person);
}

/** 画面を出す前に呼ぶ。だれかがわかるまで、何も見せない。forgetは、人が変わったときに、読んだものを捨てる。 */
export async function prepareLogin(forget: () => void): Promise<Person | null> {
  adopt((await sessionApi.getLogin()).person);
  onChange = forget;
  onSignedOut(() => void checkLogin());
  otherTabs.onmessage = () => void checkLogin();
  otherTabs.postMessage(null);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void checkLogin();
  });
  return person;
}

/** このタブでログインを変えたあとに呼ぶ。 */
export async function announceLogin(): Promise<void> {
  await checkLogin();
  otherTabs.postMessage(null);
}

const watch = (notify: () => void) => {
  watchers.add(notify);
  return () => watchers.delete(notify);
};

/** ログインしている人。登録しているかは、まだわからない（members.tsx）。 */
export function usePerson(): Person | null {
  return useSyncExternalStore(watch, () => (isLeaving ? null : person));
}

/** 画面を開き直している途中か。その間は、ログインの画面も見せない。 */
export const isReopening = () => isLeaving;

/** どのアカウントかを、本人に見せる文字。 */
export const describePerson = ({ email, displayName, provider }: Person) =>
  `${email ?? displayName}${provider === 'google' ? '' : `（${PROVIDER_NAMES[provider]}）`}`;

export function useSignOut() {
  const queries = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await sessionApi.signOut();
      await announceLogin();
    },
    onSuccess: () => queries.clear(),
  });
}

interface SignOutButtonProps {
  className?: string;
  children?: ReactNode;
}

/** このブラウザでは、どの製品からもログアウトする。 */
export function SignOutButton({ className, children = 'ログアウト' }: SignOutButtonProps) {
  const signOut = useSignOut();
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={signOut.isPending}
        onClick={() => signOut.mutate()}
      >
        {children}
      </button>
      {signOut.error && (
        <span role="alert">ログアウトできませんでした。もう一度試してください</span>
      )}
    </>
  );
}
