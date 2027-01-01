import { type ProjectSummary, type SignInProvider, WITHDRAWN_NAME } from '@brainoid/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { BalanceSection } from '../account/balance.tsx';
import { serverHasAi } from '../ai.ts';
import { api } from '../api.ts';
import { useMe } from '../app.tsx';
import { PROVIDER_NAMES, useSession } from '../auth.tsx';
import { serverHasFiles } from '../images/available.ts';
import { FILES_PATH, projectPath, SAVE_PATH, settingsPath } from '../links.ts';
import { Confirm } from '../parts/confirm.tsx';
import { formatDate, formatDay, formatYen } from '../parts/format.ts';
import { Notice } from '../parts/notice.tsx';
import { TermsLinks } from '../parts/terms-links.tsx';
import { NextTerms } from '../parts/terms-notice.tsx';
import { forgetUnsent } from '../sync/unsent.ts';
import { getNextTerms, getTerms } from '../terms.ts';
import { StorageBar } from './files.tsx';
import { WITHDRAWN } from './sign-in.tsx';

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

  const terms = getTerms();
  const nextTerms = getNextTerms();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save.mutate(String(new FormData(event.currentTarget).get('username')));
  }

  return (
    <>
      <title>アカウント | Brainoid Notes</title>
      <h1>アカウント</h1>
      <p>
        {me.displayName}
        {me.email && <small>{me.email}</small>}
      </p>
      <Profile />
      <section>
        <h2>ユーザー名</h2>
        <p>
          ほかの人と重ならない名前を、自分で決められます。最初に入っているのは、仮の名前です。
          本文でCtrl+iを押すと、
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
            <small id="username-help">
              変えても、前の名前で書いたアイコンはそのまま出ます。前の名前は、参加者に見えます。
            </small>
          </label>
          <Notice error={save.error} />
          <button type="submit" disabled={save.isPending}>
            変更を保存
          </button>
          <span role="status">{save.isSuccess && '保存しました'}</span>
        </form>
      </section>
      <section>
        <h2>Web記事の保存</h2>
        <p>
          スマホの共有ボタンや、パソコンのブックマークから、読んでいるページをノートにできます。
          <Link to={SAVE_PATH}>使い始める方法</Link>
        </p>
      </section>
      <SignInMethods />
      {serverHasAi() && <BalanceSection />}
      {serverHasFiles() && (
        <section>
          <h2>画像と録音の容量</h2>
          <StorageBar />
          <p>
            <Link to={FILES_PATH}>入れた画像と録音を見る</Link>
          </p>
        </section>
      )}
      <DeletedProjects />
      <section className="leaving">
        <button type="button" className="quiet" onClick={signOut}>
          ログアウト
        </button>
        <Withdrawal />
      </section>
      {terms && (
        <section>
          <h2>規約</h2>
          <p>
            <TermsLinks terms={terms} />（{formatDay(terms.version)}の版）
          </p>
          {nextTerms && <NextTerms terms={nextTerms} />}
        </section>
      )}
    </>
  );
}

/** 名前と写真。最初は、ログインに使ったサービスのものが入っている。 */
function Profile() {
  const me = useMe();
  const { account } = useSession();
  const queries = useQueryClient();
  const save = useMutation({
    mutationFn: api.updateProfile,
    onSuccess: async (updated) => {
      queries.setQueriesData({ queryKey: ['session'] }, updated);
      await queries.invalidateQueries({ queryKey: ['projects'] });
    },
  });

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
      <p>同じプロジェクトの参加者に見えます。前に書いたノートの履歴の名前も、一緒に変わります。</p>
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
        {account?.photoUrl && (
          <label className="check">
            <input name="usesPhoto" type="checkbox" defaultChecked={me.photoUrl !== null} />
            <img className="avatar" src={account.photoUrl} alt="" referrerPolicy="no-referrer" />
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

/** ログインに使うサービスを、足したり外したりする。選べるのが1つだけなら、何も出さない。 */
function SignInMethods() {
  const { providers, methods, addMethod, removeMethod } = useSession();
  const add = useMutation({ mutationFn: addMethod });
  const remove = useMutation({ mutationFn: removeMethod });
  const isPending = add.isPending || remove.isPending;
  if (providers.length < 2) return null;

  function change(action: typeof add, provider: SignInProvider) {
    add.reset();
    remove.reset();
    action.mutate(provider);
  }

  return (
    <section>
      <h2>ログインの方法</h2>
      <p>足しておくと、どの方法でログインしても、このアカウントに入れます。</p>
      <ul className="lines">
        {providers.map((provider) => {
          const name = PROVIDER_NAMES[provider];
          const method = methods.find((one) => one.provider === provider);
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
    </section>
  );
}

/** 退会。何が消えるかを見せて、ログインし直してもらってから消す。 */
function Withdrawal() {
  const me = useMe();
  const { signInAgain, signOut } = useSession();
  const navigate = useNavigate();
  const [asking, setAsking] = useState(false);
  const preview = useMutation({
    mutationFn: api.previewWithdrawal,
    onSuccess: ({ blocking }) => setAsking(!blocking.length),
  });
  const withdraw = useMutation({
    mutationFn: async () => {
      await signInAgain();
      await api.withdraw();
    },
    onSuccess: async () => {
      // 消せなくても、このブラウザの中に残るだけ。30日で消える。
      await forgetUnsent(me.id).catch(() => {});
      await signOut();
      navigate('/', { replace: true, state: WITHDRAWN });
    },
  });
  const close = () => {
    setAsking(false);
    withdraw.reset();
  };
  const { vanishing = [], blocking = [], balanceYen = 0 } = preview.data ?? {};

  return (
    <>
      <button
        type="button"
        className="quiet danger"
        disabled={preview.isPending}
        onClick={() => preview.mutate()}
      >
        退会する
      </button>
      <Notice error={preview.error} />
      {blocking.length > 0 && (
        <p className="notice" role="alert">
          <span>
            {blocking.map(({ slug, name }) => (
              <span key={slug}>
                「<Link to={settingsPath(slug)}>{name}</Link>」
              </span>
            ))}
            の所有者が、あなただけです。退会する前に、ほかの人を所有者にするか、プロジェクトを削除してください。
          </span>
        </p>
      )}
      {asking && (
        <Confirm
          title="退会しますか？"
          action="ログインし直して退会"
          pending={withdraw.isPending}
          error={withdraw.error}
          onConfirm={() => withdraw.mutate()}
          onClose={close}
        >
          <p>
            Brainoid Notesのアカウントと、AIとの会話
            {balanceYen >= 1 && `と、AIの残高（${formatYen(Math.floor(balanceYen))}）`}
            は、すぐに消えます。元には戻せません。
          </p>
          {vanishing.length > 0 && (
            <p>
              あなただけのプロジェクト（{vanishing.map(({ name }) => `「${name}」`).join('')}
              ）も、ノートと履歴ごと消えます。残したいものは、先に、プロジェクトの設定から書き出してください。
            </p>
          )}
          <p>
            ほかの人と使っているプロジェクトに書いた文章は残り、履歴の名前は「{WITHDRAWN_NAME}
            」に変わります。
          </p>
        </Confirm>
      )}
    </>
  );
}

/** 削除したプロジェクトを、完全に消える前なら元に戻せる。所有者にだけ見える。 */
function DeletedProjects() {
  const projects = useQuery({ queryKey: ['projects'], queryFn: api.listProjects });
  const [restored, setRestored] = useState<ProjectSummary | null>(null);
  const deleted = projects.data?.filter((project) => project.purgeAt) ?? [];
  if (!deleted.length && !restored) return null;
  return (
    <section>
      <h2>削除したプロジェクト</h2>
      <p role="status">
        {restored && (
          <>
            <Link to={projectPath(restored.slug)}>{restored.name}</Link>を元に戻しました
          </>
        )}
      </p>
      <ul className="lines">
        {deleted.map((project) => (
          <DeletedLine key={project.id} project={project} onRestored={setRestored} />
        ))}
      </ul>
    </section>
  );
}

interface DeletedLineProps {
  project: ProjectSummary;
  onRestored(project: ProjectSummary): void;
}

function DeletedLine({ project, onRestored }: DeletedLineProps) {
  const queries = useQueryClient();
  const restore = useMutation({
    mutationFn: () => api.restoreProject(project.slug),
    onSuccess: (restored) => {
      onRestored(restored);
      return queries.invalidateQueries({ queryKey: ['projects'] });
    },
  });
  return (
    <li>
      <div className="line">
        <span className="body">
          {project.name}
          <small>{formatDate(project.purgeAt ?? '')}に完全に消えます</small>
        </span>
        <button type="button" disabled={restore.isPending} onClick={() => restore.mutate()}>
          元に戻す
        </button>
      </div>
      <Notice error={restore.error} />
    </li>
  );
}
