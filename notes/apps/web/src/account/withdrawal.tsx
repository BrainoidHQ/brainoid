import { WITHDRAWN_NAME } from '@brainoid/contract';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api.ts';
import { settingsPath, WITHDRAWN_PATH } from '../links.ts';
import { usePerson } from '../login.tsx';
import { useMe } from '../members.tsx';
import { Confirm } from '../parts/confirm.tsx';
import { formatYen } from '../parts/format.ts';
import { Notice } from '../parts/notice.tsx';
import { notesUrl, openNotesUrl } from '../urls.ts';
import { getServices } from './services.ts';

/** 退会。何が消えるかを見せて、ログインし直してもらってから消す。 */
export function Withdrawal() {
  const me = useMe();
  const person = usePerson();
  const [asking, setAsking] = useState(false);
  const preview = useMutation({
    mutationFn: api.previewWithdrawal,
    onSuccess: ({ blocking }) => setAsking(!blocking.length),
  });
  const withdraw = useMutation({
    mutationFn: async () => {
      if (person) await getServices().signInAgain(person);
      await api.withdraw();
    },
    // 送らないまま残っていた文章は、Notesの住所にあるので、そちらで消す。
    onSuccess: () => location.replace(openNotesUrl(`${WITHDRAWN_PATH}#${me.id}`)),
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
                「<a href={notesUrl(settingsPath(slug))}>{name}</a>」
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
            Brainoidのアカウントと、AIとの会話
            {balanceYen >= 1 && `と、AIの残高（${formatYen(Math.floor(balanceYen))}）`}
            は、すぐに消えます。どの端末からもログアウトします。元には戻せません。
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
