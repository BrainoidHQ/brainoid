import type { ProjectSummary } from '@brainoid/contract';
import type { Database } from '../db/client.ts';
import { log } from '../log.ts';
import { importPages } from '../pages/transfer.ts';

export const GUIDE_TITLE = 'はじめに';

/**
 * 新しいプロジェクトに最初から入っている、使い方のページ。
 * ふつうのページなので、読むだけでなく、書き換えて試せる。消してもよい。
 */
export const guideText = (hasAi: boolean): string => `\
このページは、使い方の見本です。どこを押しても書き換えられるので、試しながら読んでください。いらなくなったら、右上の「…」から削除できます。

## まず、書いてみる
白いところなら、どこでも押してすぐに書けます。保存のボタンはありません。書いたそばから保存されます。
下の空いた行を押して、「/」を打ってみてください。見出しや引用など、入れられるものの一覧が出ます。


## 行の形を変える
- 行の頭で「-」と空白を打つと、箇条書きになります
  - 行の頭で空白を打つと、1段深くなります
  - 行の頭でBackspaceを押すと、1段戻ります
> 「>」と空白を打つと、引用になります。

「#」と空白を打つと、見出しになります。覚えなくても、「/」の一覧からいつでも選べます。

## 文字を目立たせる
この文のどこかをなぞって選んでみてください。すぐそばに、**太字**や~~取り消し線~~のボタンが出ます。

## ページをつなげる
\`[[\` に続けてページの名前を書くと、リンクになります。まだないページでも大丈夫です。
[[最初のメモ]] を押すと、そのページを書き始められます。

## 本や人物のページに、項目を付ける
タイトルの下の「型を付ける」で「本」のような型を選ぶと、同じ型のページが「本」のページに集まります。
「著者」のような項目も足せます。本文に \`著者:: [[宮沢賢治]]\` と打ってEnterを押しても、上の欄に入ります。
「本」のページの種類を「クラス」に変えると、どの本のページにも出す項目を決められます。
${
  hasAi
    ? `
## AIに聞く
「/」の一覧から「AIに聞く」を選び、同じ行に質問を書いてEnterを押すと、すぐ下に返事が来ます。
`
    : ''
}
## 探す、誘う
- Ctrl+K（MacはCmd+K）で、どのページからでも探せます
- プロジェクトの「設定」で招待リンクを作ると、同じページを一緒に書けます
- ScrapboxやMarkdownのページも、「設定」から取り込めます`;

/** 使い方のページがなくても困らないので、入れられなくても、プロジェクトは作れたことにする。 */
export async function addGuide(
  db: Database,
  project: ProjectSummary,
  userId: string,
  hasAi: boolean,
): Promise<void> {
  try {
    await importPages(db, project, userId, [{ title: GUIDE_TITLE, markdown: guideText(hasAi) }]);
  } catch (err) {
    log.error({ err, projectId: project.id }, '使い方のページを作れませんでした');
  }
}
