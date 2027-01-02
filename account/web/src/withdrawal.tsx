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
    // 送らないまま残っていた文章は、Notesの住所にあるので、そちらで消す。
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
            {plusUntil && `と、${formatDay(plusUntil)}までのBrainoid Plus`}
            は、すぐに消えます。どの端末からもログアウトします。元には戻せません。
          </p>
          {returnedYen > 0 && (
            <p>
              残高のうち、買って使わなかった{formatYen(returnedYen)}
              は、払ったカードに返します。カードに戻るまで、ふつう5〜10営業日かかります。
            </p>
          )}
          {isPaying && (
            <p>
              Brainoid
              Plusと、カードでの会費の支払いも、すぐに終わります。残りの日数分の返金はありません。
            </p>
          )}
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
