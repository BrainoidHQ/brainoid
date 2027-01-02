import { PAUSABLE, type Pausable, type Pause } from '@brainoid/account-contract';
import { Confirm } from '@brainoid/shared-web/parts/confirm.tsx';
import { formatTime } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { adminApi } from '../api.ts';

const queryKey = ['pauses'];

/** それぞれを止めると、何が起きて、何がそのまま使えるか。急いでいるときに、読んで選べるように書く。 */
const ABOUT: Record<Pausable, { name: string; effect: string; when: string }> = {
  ai: {
    name: 'AI',
    effect: '実行中のAIも停止します。ノートは引き続き読み書きできます。',
    when: 'AIの費用が急に増えたとき',
  },
  outside: {
    name: '外部のAIとの連携',
    effect:
      'ClaudeやChatGPTなど、外部のAIからノートを読めなくなります。新しく連携することもできません。連携の設定は残るので、再開するとまた読めるようになります。',
    when: '外部のAIを通じて、ノートが読み取られているおそれがあるとき',
  },
  signup: {
    name: '新規登録',
    effect:
      '招待やクーポンを持っている人も登録できなくなります。すでに登録している人は引き続き利用できます。',
    when: '偽のアカウントが増え続けるとき',
  },
  payments: {
    name: 'カードでの支払い',
    effect:
      'Brainoid Plusの申し込みと、AIの残高の購入ができなくなります。申し込み済みの人の利用、毎月の引き落とし、解約には影響しません。',
    when: '盗まれたカードの使用が疑われる支払いが続くとき',
  },
  files: {
    name: 'ファイルの追加',
    effect: '画像や録音を新しく追加できなくなります。追加済みのファイルは引き続き閲覧できます。',
    when: '大量のファイルが送信されているとき',
  },
  public: {
    name: '公開ノート',
    effect:
      'ログインしていない人は、すべての公開ノートを閲覧できなくなります。公開の設定は変わりません。',
    when: '多数の公開ノートが悪用されたとき',
  },
  service: {
    name: 'サービス全体',
    effect:
      'だれも利用できなくなります。書きかけの文章は各自の端末に残り、再開すると送信されます。この管理画面は引き続き使えます。',
    when: 'ほかの人のノートが見えてしまうなど、重大な不具合があるとき',
  },
};

/** 問題が起きたときに開く。止めても何も消えず、いつでも元に戻せる。 */
export function EmergencyPage() {
  const queries = useQueryClient();
  const [asking, setAsking] = useState<Pausable | 'logins' | null>(null);
  const [done, setDone] = useState('');
  const pauses = useQuery({ queryKey, queryFn: adminApi.listPauses, staleTime: 0 });
  const finish = (message: string) => {
    setAsking(null);
    setDone(message);
    return queries.invalidateQueries({ queryKey });
  };
  const pause = useMutation({
    mutationFn: adminApi.pause,
    onSuccess: (_, what) => finish(`${ABOUT[what].name}を停止しました`),
  });
  const resume = useMutation({
    mutationFn: adminApi.resume,
    onSuccess: (_, what) => finish(`${ABOUT[what].name}を再開しました`),
  });
  const signOut = useMutation({
    mutationFn: adminApi.signEveryoneOut,
    onSuccess: ({ count }) => finish(`全員をログアウトさせました（端末${count}台）`),
  });
  const close = () => {
    setAsking(null);
    pause.reset();
    signOut.reset();
  };

  return (
    <>
      <title>緊急 | Brainoid Admin</title>
      <nav className="bar">
        <Link to="/">管理画面</Link>
      </nav>
      <h1>緊急</h1>
      <p>
        問題が起きたときに、機能を個別に停止できます。数秒で反映されます。データは消えず、いつでも再開できます。操作した内容はSlackにも通知されます。
      </p>
      <p role="status">{done}</p>
      <Notice error={pauses.error} onRetry={() => pauses.refetch()} />
      <Notice error={resume.error} />
      {pauses.data && (
        <ul className="lines">
          {PAUSABLE.map((what) => (
            <PauseLine
              key={what}
              what={what}
              paused={pauses.data.find((each) => each.what === what)}
              isPending={resume.isPending}
              onPause={() => setAsking(what)}
              onResume={() => resume.mutate(what)}
            />
          ))}
        </ul>
      )}
      <section>
        <h2>全員をログアウトさせる</h2>
        <p>
          ログイン情報が漏れたおそれがあるときに使います。ログインし直せば、どの端末でも引き続き利用できます。外部のAIとの連携も解除されます。
        </p>
        <button type="button" className="danger" onClick={() => setAsking('logins')}>
          全員をログアウトさせる
        </button>
      </section>
      {asking === 'logins' && (
        <Confirm
          title="全員をログアウトさせますか？"
          action="ログアウトさせる"
          pending={signOut.isPending}
          error={signOut.error}
          onConfirm={() => signOut.mutate()}
          onClose={close}
        >
          <p>
            開いている画面もすぐにログアウトされます。書きかけの文章は各自の端末に残り、ログインし直すと送信されます。この操作は元に戻せません。外部のAIを使っている人は、連携し直す必要があります。
          </p>
        </Confirm>
      )}
      {asking && asking !== 'logins' && (
        <Confirm
          title={`${ABOUT[asking].name}を停止しますか？`}
          action="停止"
          pending={pause.isPending}
          error={pause.error}
          onConfirm={() => pause.mutate(asking)}
          onClose={close}
        >
          <p>{ABOUT[asking].effect}</p>
        </Confirm>
      )}
    </>
  );
}

interface PauseLineProps {
  what: Pausable;
  paused: Pause | undefined;
  isPending: boolean;
  onPause(): void;
  onResume(): void;
}

function PauseLine({ what, paused, isPending, onPause, onResume }: PauseLineProps) {
  const { name, effect, when } = ABOUT[what];
  return (
    <li>
      <div className="line">
        <span className="body">
          {name}
          <small>{when}</small>
          <small>{effect}</small>
          {paused && <small>{formatTime(paused.pausedAt)}から停止中です。</small>}
        </span>
        {paused ? (
          <button
            type="button"
            className="quiet"
            aria-label={`${name}を再開`}
            disabled={isPending}
            onClick={onResume}
          >
            再開
          </button>
        ) : (
          <button
            type="button"
            className="quiet danger"
            aria-label={`${name}を停止`}
            onClick={onPause}
          >
            停止
          </button>
        )}
      </div>
    </li>
  );
}
