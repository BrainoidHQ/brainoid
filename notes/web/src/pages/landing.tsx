import { serverHasAi, usesBalance } from '@brainoid/shared-web/ai.ts';
import { getContactEmail } from '@brainoid/shared-web/contact.ts';
import { ContactLink } from '@brainoid/shared-web/parts/contact-link.tsx';
import { Logo } from '@brainoid/shared-web/parts/logo.tsx';
import { TermsLinks } from '@brainoid/shared-web/parts/terms-links.tsx';
import { getTerms } from '@brainoid/shared-web/terms.ts';
import type { ReactNode } from 'react';
import { isInviteOnly } from '../signup.ts';
import {
  AgentSample,
  LinkingSample,
  NoteSample,
  RewritingSample,
  ShelfSample,
  WritingSample,
} from './landing-samples.tsx';
import { SignInLink } from './sign-in.tsx';

const SOURCE_URL = 'https://github.com/BrainoidHQ/brainoid';

/**
 * ログインしていない人が最初に見る、製品の紹介。
 * ここに書いてよいのは、いまできることだけ。機能、登録の条件、AIの料金を変えたら、ここも直す。
 */
export function Landing() {
  const hasAi = serverHasAi();
  const inviteOnly = isInviteOnly();
  const terms = getTerms();
  const contactEmail = getContactEmail();

  return (
    <div className="landing">
      <header className="top">
        <span className="wordmark">
          <Logo />
        </span>
      </header>
      <main>
        <div className="hero">
          <div className="pitch">
            <h1>
              <span>書いて、</span>
              <span>つなげて、</span>
              <span>話せるノート。</span>
            </h1>
            <p>
              思いついたことを書いて、言葉をリンクにするだけで、ノートどうしがつながります。
              {hasAi && '気になったことは、書いているその場でAIに聞けます。'}
            </p>
            <div className="entrance" id="sign-in">
              <SignInLink className="button primary" />
              <p className="aside">
                {inviteOnly
                  ? '現在は招待制です。初めての方は、招待リンクかクーポンのリンクから始めてください。'
                  : '初めての方も、ここから無料で始められます。'}
              </p>
            </div>
          </div>
          <NoteSample hasAi={hasAi} />
        </div>

        <Feature title="開いたら、すぐに書ける" sample={<WritingSample />}>
          <p>
            タイトルを付けたら、あとは白い紙に書くように書き進めるだけ。内容は自動で保存され、いつでも以前の版に戻せます。
          </p>
          <p>
            見出しや引用は「/」の一覧から選べるので、記号を覚える必要はありません。同じノートを何人かで同時に編集しても、だれの文章も失われません。
          </p>
        </Feature>

        <Feature title="フォルダに分けず、リンクでつなぐ" sample={<LinkingSample />}>
          <p>
            <code>[[宮沢賢治]]</code>
            のように書くと、その名前のノートへのリンクになります。まだ作っていないノートにも、先にリンクしておけます。
          </p>
          <p>
            ノートを開くと、つながっているノートが下に並びます。どこに書いたか忘れても、つながりからたどれます。
          </p>
        </Feature>

        <section className="shelf">
          <h2>本のノートが、そのまま本の一覧に</h2>
          <p>
            ノートに「本」のような型を付けると、同じ型のノートが1つの一覧に集まります。「著者」や「読んだ日」といった項目も自由に追加できます。
          </p>
          <ShelfSample />
        </section>

        {hasAi && (
          <>
            <Feature title="AIは、頼んだときだけ手伝う" sample={<RewritingSample />}>
              <p>
                <code>@AI</code>
                に続けて質問を書いてEnterを押すと、すぐ下に返事が届きます。AIは、つながっているノートを読んで答えます。Webで調べた内容には出典が付きます。
              </p>
              <p>
                文章を直したいときは、選択して「AIで直す」を押します。表示されるのは変更案で、置き換えるかどうかはあなたが決められます。
              </p>
            </Feature>

            <Feature title="繰り返しの作業は、ノートに書いて任せる" sample={<AgentSample />}>
              <p>
                頼みたいことと「いつ」をノートに書くと、その時刻にAIが実行し、結果を新しいノートにまとめます。
              </p>
              <p>
                実行されるのは、プロジェクトの所有者が承認した指示だけです。人が書いた文章を書き換えたり、削除したりすることはありません。
              </p>
            </Feature>
          </>
        )}

        <section className="promises">
          <h2>だれに見せるかも、どう使うかも、自分で決められる</h2>
          <dl>
            <div>
              <dt>公開範囲</dt>
              <dd>
                ノートを見られるのは、同じプロジェクトの参加者だけです。一般公開したいノートは、所有者が1つずつ選んで公開できます。
              </dd>
            </div>
            <div>
              <dt>書き出しと取り込み</dt>
              <dd>
                ノート1つでも、プロジェクト全体でも、Markdownのファイルとして書き出せます。取り込みにも対応しています。
              </dd>
            </div>
            <div>
              <dt>ソースコード</dt>
              <dd>
                <a href={SOURCE_URL} target="_blank" rel="noreferrer">
                  だれでも読めるように公開
                </a>
                しています。ライセンスはAGPL-3.0です。
              </dd>
            </div>
          </dl>
        </section>

        <section className="joining">
          <h2>{inviteOnly ? 'ご利用には招待が必要です' : '無料で始められます'}</h2>
          {inviteOnly && (
            <p>
              利用中の方から、招待リンクかクーポンのリンクを受け取ってください。招待リンクを開くと、その方のプロジェクトに参加できます。クーポンのリンクを開くと、自分のプロジェクトから始められます。
            </p>
          )}
          <p>
            ノートの機能はすべて無料で使えます。
            {hasAi &&
              (usesBalance()
                ? 'AIの料金は、使った分だけ残高から差し引かれます。月額料金はなく、登録するとお試し用の残高が付きます。残高を使い切っても、ノートはそのまま書き続けられます。'
                : 'AIの利用量には毎月の上限がありますが、使い切ってもノートはそのまま書き続けられます。')}
          </p>
          <a href="#sign-in">ログインに戻る</a>
        </section>
      </main>
      {(terms || contactEmail) && (
        <footer>
          {terms && (
            <p>
              <TermsLinks terms={terms} />
            </p>
          )}
          {contactEmail && (
            <p>
              お問い合わせ：
              <ContactLink email={contactEmail} about="Brainoid Notesについて" />
            </p>
          )}
        </footer>
      )}
    </div>
  );
}

interface FeatureProps {
  title: string;
  sample: ReactNode;
  children: ReactNode;
}

const Feature = ({ title, sample, children }: FeatureProps) => (
  <section className="feature">
    <div>
      <h2>{title}</h2>
      {children}
    </div>
    {sample}
  </section>
);
