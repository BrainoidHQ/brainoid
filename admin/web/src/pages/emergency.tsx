import { PAUSABLE, type Pausable, type Pause } from '@brainoid/contract';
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
    effect: '動いているAIの仕事も止まります。ノートは、そのまま読み書きできます。',
    when: 'AIの費用が急に増えたとき',
  },
  outside: {
    name: '外部のAIとの連携',
    effect:
      'ClaudeやChatGPTなど、外部のAIからノートを読めなくなります。新しく連携することもできません。連携の設定は残るので、元に戻すとまた読めるようになります。',
    when: '外部のAIを通じて、ノートが読み取られているおそれがあるとき',
  },
  signup: {
    name: '新しい登録',
    effect: '招待やクーポンを持つ人も、登録できません。もう使っている人は、そのまま使えます。',
    when: '偽のアカウントが増え続けるとき',
  },
  payments: {
    name: 'カードでの支払い',
    effect:
      'Brainoid Plusの申し込みと、AIの残高の購入ができなくなります。申し込み済みの人の利用、毎月の引き落とし、解約は、そのまま続きます。',
    when: '盗まれたカードを使ったような、不審な支払いが続くとき',
  },
  files: {
    name: 'ファイルの追加',
    effect: '画像と録音を、新しく入れられません。入れてあるものは、そのまま見られます。',
    when: '大量のファイルが送られてくるとき',
  },
  public: {
    name: '公開ノート',
    effect: 'どの公開ノートも、ログインしていない人には読めません。公開の設定は変わりません。',
    when: '公開ノートが、まとめて悪用されたとき',
  },
  service: {
    name: 'サービス全体',
    effect:
      'だれも使えません。書いている途中の文章は、その人の端末に残り、元に戻すと送られます。この管理画面は使えます。',
    when: 'ほかの人のノートが見えるなど、重い不具合があるとき',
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
    onSuccess: (_, what) => finish(`${ABOUT[what].name}を止めました`),
  });
  const resume = useMutation({
    mutationFn: adminApi.resume,
    onSuccess: (_, what) => finish(`${ABOUT[what].name}を元に戻しました`),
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
        問題が起きたときに、機能を1つずつ止められます。数秒で効きます。何も消えず、いつでも元に戻せます。したことは、Slackにも届きます。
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
          ログインの情報が漏れたおそれがあるときに使います。どの端末も、ログインし直すと、そのまま使えます。外部のAIとの連携も解除されます。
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
            開いている画面も、すぐに切れます。書いている途中の文章は、その人の端末に残り、ログインし直すと送られます。切ったログインは、元に戻せません。外部のAIを使っている人は、連携し直す必要があります。
          </p>
        </Confirm>
      )}
      {asking && asking !== 'logins' && (
        <Confirm
          title={`${ABOUT[asking].name}を止めますか？`}
          action="止める"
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
          {paused && <small>{formatTime(paused.pausedAt)}から止めています。</small>}
        </span>
        {paused ? (
          <button
            type="button"
            className="quiet"
            aria-label={`${name}を元に戻す`}
            disabled={isPending}
            onClick={onResume}
          >
            元に戻す
          </button>
        ) : (
          <button
            type="button"
            className="quiet danger"
            aria-label={`${name}を止める`}
            onClick={onPause}
          >
            止める
          </button>
        )}
      </div>
    </li>
  );
}
