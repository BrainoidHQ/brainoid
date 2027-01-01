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
                  ? 'いまは招待制です。初めての人は、招待かクーポンのリンクから始めてください。'
                  : '初めての人も、ここから無料で始められます。'}
              </p>
            </div>
          </div>
          <NoteSample hasAi={hasAi} />
        </div>

        <Feature title="開いて、すぐに書く" sample={<WritingSample />}>
          <p>
            タイトルを付けたら、あとは白い紙に書くだけです。保存のボタンはありません。書いたそばから保存され、前の版にも戻せます。
          </p>
          <p>
            見出しや引用は「/」の一覧から選べるので、記号を覚えなくても書けます。同じノートを何人かで同時に書いても、だれの文字も消えません。
          </p>
        </Feature>

        <Feature title="フォルダに分けず、リンクでつなぐ" sample={<LinkingSample />}>
          <p>
            <code>[[宮沢賢治]]</code>
            のように書くと、その名前のノートへのリンクになります。まだないノートにも、先につないでおけます。
          </p>
          <p>
            ノートを開くと、そこにつながっているノートが下に並びます。どこにしまったかを覚えていなくても、つながりからたどれます。
          </p>
        </Feature>

        <section className="shelf">
          <h2>本のノートは、本の一覧になる</h2>
          <p>
            ノートに「本」のような型を付けると、同じ型のノートが1つの一覧に集まります。「著者」や「読んだ日」のような項目も、好きに足せます。
          </p>
          <ShelfSample />
        </section>

        {hasAi && (
          <>
            <Feature title="AIは、頼まれたときだけ手伝う" sample={<RewritingSample />}>
              <p>
                <code>@AI</code>
                に続けて質問を書き、Enterを押すと、すぐ下に返事が来ます。AIは、つながっているノートを読んで答えます。Webで調べたことには、出典が付きます。
              </p>
              <p>
                文章を直してほしいときは、選んで「AIで直す」を押します。出てくるのは案だけで、置き換えるかどうかは、あなたが決めます。
              </p>
            </Feature>

            <Feature title="くり返すことは、ノートに書いて任せる" sample={<AgentSample />}>
              <p>
                頼みたいことと「いつ」をノートに書くと、その時刻にAIが働き、結果を新しいノートにします。
              </p>
              <p>
                動くのは、プロジェクトの所有者が承認した指示だけです。人が書いた文章を、書き換えたり消したりはしません。
              </p>
            </Feature>
          </>
        )}

        <section className="promises">
          <h2>見せる人も、持ち出すときも、自分で決める</h2>
          <dl>
            <div>
              <dt>見える人</dt>
              <dd>
                書いたノートは、同じプロジェクトの参加者だけに見えます。外に見せたいノートは、所有者が1つずつ選んで公開できます。
              </dd>
            </div>
            <div>
              <dt>持ち出し</dt>
              <dd>
                1つのノートも、プロジェクトの全体も、Markdownのファイルで書き出せます。取り込みもできます。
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
          <h2>{inviteOnly ? 'いまは、招待された人だけが使えます' : '無料で始められます'}</h2>
          {inviteOnly && (
            <p>
              使っている人から、招待かクーポンのリンクを送ってもらってください。招待のリンクを開くと、その人のプロジェクトに参加できます。クーポンのリンクを開くと、自分のプロジェクトから始められます。
            </p>
          )}
          <p>
            ノートの機能は、どれも無料で使えます。
            {hasAi &&
              (usesBalance()
                ? 'AIは、使った分だけ残高から引きます。月々の料金はなく、登録するとお試しの残高が付きます。使い切っても、ノートはそのまま書き続けられます。'
                : 'AIに聞ける量には毎月の上限がありますが、使い切っても、ノートはそのまま書き続けられます。')}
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
              問い合わせ先：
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
