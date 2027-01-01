import type { Person, SignInProvider } from '@brainoid/account/contract';
import { PROVIDER_NAMES, usePerson } from '@brainoid/shared-web/login.tsx';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { getServices, type SignInMethod } from './services.ts';

/** ログインに使うサービスを、足したり外したりする。選べるのが1つだけなら、何も出さない。 */
export function SignInMethods() {
  const person = usePerson();
  if (!person || getServices().providers.length < 2) return null;
  return (
    <section>
      <h2>ログインの方法</h2>
      <p>足しておくと、どの方法でログインしても、このアカウントに入れます。</p>
      <Methods person={person} />
    </section>
  );
}

function Methods({ person }: { person: Person }) {
  const services = getServices();
  const queries = useQueryClient();
  const [methods, setMethods] = useState(() => services.methodsOf(person));
  const onSuccess = () => {
    setMethods(services.methodsOf(person));
    return queries.invalidateQueries({ queryKey: ['session'] });
  };
  const open = useMutation({ mutationFn: () => services.signInAgain(person), onSuccess });
  const add = useMutation({
    mutationFn: (provider: SignInProvider) => services.addMethod(person, provider),
    onSuccess,
  });
  const remove = useMutation({
    mutationFn: (provider: SignInProvider) => services.removeMethod(person, provider),
    onSuccess,
  });
  const isPending = add.isPending || remove.isPending;

  // 置きっぱなしの画面から、ほかの人に、自分のログインの方法を足されないようにする。
  if (!methods) {
    return (
      <>
        <p>いまは{PROVIDER_NAMES[person.provider]}でログインしています。</p>
        <button type="button" disabled={open.isPending} onClick={() => open.mutate()}>
          ログインし直して変える
        </button>
        <Notice error={open.error} />
      </>
    );
  }

  function change(action: typeof add, provider: SignInProvider) {
    add.reset();
    remove.reset();
    action.mutate(provider);
  }
  const methodOf = (provider: SignInProvider): SignInMethod | undefined =>
    methods.find((one) => one.provider === provider);

  return (
    <>
      <ul className="lines">
        {services.providers.map((provider) => {
          const name = PROVIDER_NAMES[provider];
          const method = methodOf(provider);
          return (
            <li key={provider}>
              <div className="line">
                <span className="body">
                  {name}
                  <small>{method ? method.account : 'まだ足していません'}</small>
                </span>
                {!method && (
                  <button
                    type="button"
                    aria-label={`${name}を足す`}
                    disabled={isPending}
                    onClick={() => change(add, provider)}
                  >
                    足す
                  </button>
                )}
                {method && methods.length > 1 && (
                  <button
                    type="button"
                    className="quiet"
                    aria-label={`${name}を外す`}
                    disabled={isPending}
                    onClick={() => change(remove, provider)}
                  >
                    外す
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <p role="status">
        {add.isSuccess && `${PROVIDER_NAMES[add.variables]}でもログインできます`}
        {remove.isSuccess && `${PROVIDER_NAMES[remove.variables]}では、ログインできなくなりました`}
      </p>
      <Notice error={add.error ?? remove.error} />
    </>
  );
}
