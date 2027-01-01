import { SIGN_IN_PROVIDERS, type SignInProvider } from '@brainoid/account/contract';
import { PROVIDER_NAMES } from '@brainoid/shared-web/login.tsx';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useMutation } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { getServices } from './services.ts';

/** サービスを選んでログインする。済むと、画面がその人のものになる。 */
export function SignInButtons() {
  const { isLocal, providers, signIn } = getServices();
  const enter = useMutation({ mutationFn: (attempt: () => Promise<void>) => attempt() });
  return (
    <>
      {isLocal ? (
        <LocalForm isPending={enter.isPending} onEnter={enter.mutate} />
      ) : (
        <div className="entrances">
          {providers.map((provider, index) => (
            <button
              key={provider}
              type="button"
              className={index === 0 ? 'primary' : undefined}
              disabled={enter.isPending}
              onClick={() => enter.mutate(() => signIn(provider))}
            >
              {PROVIDER_NAMES[provider]}でログイン
            </button>
          ))}
        </div>
      )}
      <Notice error={enter.error} />
    </>
  );
}

interface LocalFormProps {
  isPending: boolean;
  onEnter(attempt: () => Promise<void>): void;
}

function LocalForm({ isPending, onEnter }: LocalFormProps) {
  const { providers, signInLocally } = getServices();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const provider: SignInProvider =
      SIGN_IN_PROVIDERS.find((one) => one === form.get('provider')) ?? 'google';
    onEnter(() => signInLocally(provider, String(form.get('email'))));
  }

  return (
    <form className="inline" onSubmit={submit}>
      <label>
        開発用のメールアドレス
        <input name="email" type="email" defaultValue="you@example.com" required />
      </label>
      {providers.length > 1 && (
        <label>
          サービス
          <select name="provider">
            {providers.map((provider) => (
              <option key={provider} value={provider}>
                {PROVIDER_NAMES[provider]}
              </option>
            ))}
          </select>
        </label>
      )}
      <button type="submit" className="primary" disabled={isPending}>
        ログイン
      </button>
    </form>
  );
}
