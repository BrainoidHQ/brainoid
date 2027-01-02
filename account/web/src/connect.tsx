import type { ConnectingApp, ConnectionRequest } from '@brainoid/account-contract';
import { describePerson, SignOutButton, usePerson } from '@brainoid/shared-web/login.tsx';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { accountUrl, notesUrl } from '@brainoid/shared-web/urls.ts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useLocation } from 'react-router';
import { accountApi } from './api.ts';
import { ProjectChoice } from './project-choice.tsx';

/**
 * 外部のアプリ（ClaudeやChatGPTなど）に、ノートを読む許可を出す画面。アプリが、ここを開く。
 *
 * このURLは、だれでも作れて、人に踏ませられる。だから、何も選んでいない状態から始め、
 * だれに、何を渡すのかを読んでから、自分で選んで押してもらう。
 */
export function ConnectPage() {
  const { search } = useLocation();
  const [asked] = useState<ConnectionRequest>(() =>
    Object.fromEntries(new URLSearchParams(search)),
  );
  const person = usePerson();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const preview = useQuery({
    queryKey: ['connection', asked],
    queryFn: () => accountApi.previewConnection(asked),
    // 選んでいる途中で、読み直した中身に差し替えない。
    staleTime: Number.POSITIVE_INFINITY,
  });
  const answer = useMutation({
    mutationFn: (isAllowed: boolean) =>
      isAllowed
        ? accountApi.allowConnection(asked, [...chosen])
        : accountApi.refuseConnection(asked),
    onSuccess: ({ to }) => location.replace(to),
  });

  if (preview.error) {
    return (
      <main className="door">
        <title>連携できません | Brainoid Account</title>
        <h1>連携できませんでした</h1>
        <Notice error={preview.error} />
        <a href={accountUrl('/#connections')}>連携の方法を見る</a>
      </main>
    );
  }
  if (!preview.data) return null;

  const { app, projects } = preview.data;
  const title = app.company ? `${app.name}と連携` : `「${app.name}」という名前のアプリと連携`;
  // アプリへ戻るまでの間に、もう一度押せないようにする。
  const isBusy = answer.isPending || answer.isSuccess;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    answer.mutate(true);
  }

  return (
    <main className="door">
      <title>{`${title} | Brainoid Account`}</title>
      <h1>{title}</h1>
      <Identity app={app} />
      <ul className="points">
        <li>選択したプロジェクトのノートを検索して読めるようになります。編集や削除はできません</li>
        <li>
          読み取られた内容は、{app.company ?? 'このアプリと、アプリが使うAIの提供会社'}
          に送信されます。送信後のデータの取り扱いは、そのサービスの規約に従います
        </li>
        <li>アプリとの連携は、アカウントの画面でいつでも解除できます</li>
      </ul>
      {projects.length ? (
        <form className="fields" onSubmit={submit}>
          <ProjectChoice
            projects={projects}
            chosen={chosen}
            disabled={isBusy}
            onChange={setChosen}
          />
          <Notice error={answer.error} />
          <div className="pair">
            <button type="submit" className="primary" disabled={isBusy || !chosen.size}>
              許可して連携
            </button>
            <button type="button" disabled={isBusy} onClick={() => answer.mutate(false)}>
              キャンセル
            </button>
          </div>
        </form>
      ) : (
        <p>
          アクセスを許可できるプロジェクトがまだありません。
          <a href={notesUrl()}>Brainoid Notesを開いて作成</a>
        </p>
      )}
      <p className="aside">
        {person && describePerson(person)}のノートと連携します。
        <SignOutButton className="quiet">別のアカウントを使う</SignOutButton>
      </p>
    </main>
  );
}

/** だれにつなぐのか。名前は何とでも名乗れるので、確かなこと（戻る場所）を、必ず見せる。 */
function Identity({ app: { host, company } }: { app: ConnectingApp }) {
  if (company) {
    return (
      <p>
        {company}のサービスです。許可すると、<strong>{host}</strong>に戻ります。
      </p>
    );
  }
  if (host) {
    return (
      <p>
        許可すると、<strong>{host}</strong>
        に戻ります。Brainoidは、このアプリの名前が本物かどうかを確認していません。このアドレスに心当たりがない場合は、連携しないでください。
      </p>
    );
  }
  return (
    <p>
      このコンピューターで動作しているアプリです。Brainoidは、このアプリの名前が本物かどうかを確認していません。自分で連携を始めた覚えがない場合は、連携しないでください。
    </p>
  );
}
