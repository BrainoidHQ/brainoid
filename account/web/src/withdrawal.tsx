import { WITHDRAWN_NAME } from '@brainoid/shared-contract';
import { settingsPath, WITHDRAWN_PATH } from '@brainoid/shared-web/links.ts';
import { usePerson } from '@brainoid/shared-web/login.tsx';
import { useMe } from '@brainoid/shared-web/members.tsx';
import { Confirm } from '@brainoid/shared-web/parts/confirm.tsx';
import { formatDay, formatYen } from '@brainoid/shared-web/parts/format.ts';
import { Notice } from '@brainoid/shared-web/parts/notice.tsx';
import { notesUrl, openNotesUrl } from '@brainoid/shared-web/urls.ts';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { accountApi } from './api.ts';
import { getServices } from './services.ts';

/** 退会。何が消えるかを見せて、ログインし直してもらってから消す。 */
export function Withdrawal() {
  const me = useMe();
  const person = usePerson();
  const [asking, setAsking] = useState(false);
  const preview = useMutation({
    mutationFn: accountApi.previewWithdrawal,
    onSuccess: ({ blocking }) => setAsking(!blocking.length),
  });
  const withdraw = useMutation({
    mutationFn: async () => {
      if (person) await getServices().signInAgain(person);
      await accountApi.withdraw();
    },
    // 送らないまま残っていた文章は、Notesのアドレスにあるので、そちらで消す。
    onSuccess: () => location.replace(openNotesUrl(`${WITHDRAWN_PATH}#${me.id}`)),
  });
  const close = () => {
    setAsking(false);
    withdraw.reset();
  };
  const {
    vanishing = [],
    blocking = [],
    balanceYen = 0,
    returnedYen = 0,
    plusUntil = null,
    isPaying = false,
  } = preview.data ?? {};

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
            の所有者はあなただけです。退会する前に、ほかの人を所有者にするか、プロジェクトを削除してください。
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
            Brainoidのアカウント、AIとの会話
            {balanceYen >= 1 && `、AIの残高（${formatYen(Math.floor(balanceYen))}）`}
            {plusUntil && `、${formatDay(plusUntil)}までのBrainoid Plus`}
            はすぐに削除され、元に戻せません。すべての端末からログアウトされます。
          </p>
          {returnedYen > 0 && (
            <p>
              購入した残高の未使用分{formatYen(returnedYen)}
              は、支払いに使ったカードに返金します。返金には通常5〜10営業日かかります。
            </p>
          )}
          {isPaying && (
            <p>
              Brainoid
              Plusもすぐに終了し、カードからの引き落としは停止します。残りの日数分の返金はありません。
            </p>
          )}
          {vanishing.length > 0 && (
            <p>
              あなただけのプロジェクト（{vanishing.map(({ name }) => `「${name}」`).join('')}
              ）も、ノートや履歴ごと削除されます。残しておきたいものは、事前にプロジェクトの設定から書き出してください。
            </p>
          )}
          <p>
            ほかの人と共有しているプロジェクトに書いた文章は残り、履歴に表示される名前は「
            {WITHDRAWN_NAME}」に変わります。
          </p>
        </Confirm>
      )}
    </>
  );
}
