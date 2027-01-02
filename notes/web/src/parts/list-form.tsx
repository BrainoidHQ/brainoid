import { Choice, Choices } from '@brainoid/shared-web/parts/choice.tsx';
import { useState } from 'react';

/** 一覧の形式。グリッドはカバー画像とタイトルで、リストは1行ずつか表で見せる。選ぶまでは、グリッド。 */
export type ListForm = 'grid' | 'list';

const STORED = 'brainoid-list-form';

/**
 * 選んだ形式は、一覧ごとに、このブラウザに覚えておく。本は表紙で、会議は表で、と見せ方を分けられる。
 * 覚えられない設定のブラウザでも、切り替えはできる。
 */
export function useListForm(place = ''): [ListForm, (form: ListForm) => void] {
  const key = place ? `${STORED} ${place}` : STORED;
  const [chosen, setChosen] = useState<{ key: string; form: ListForm } | null>(null);
  const choose = (form: ListForm) => {
    setChosen({ key, form });
    try {
      localStorage.setItem(key, form);
    } catch {
      // 次に開いたときに、グリッドに戻るだけ。
    }
  };
  return [chosen?.key === key ? chosen.form : readForm(key), choose];
}

function readForm(key: string): ListForm {
  try {
    return localStorage.getItem(key) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}

export const ListFormChoices = (props: { form: ListForm; onChoose: (form: ListForm) => void }) => (
  <Choices label="一覧の形式">
    <Choice isChosen={props.form === 'grid'} onChoose={() => props.onChoose('grid')}>
      グリッド
    </Choice>
    <Choice isChosen={props.form === 'list'} onChoose={() => props.onChoose('list')}>
      リスト
    </Choice>
  </Choices>
);
