import type { ReactNode } from 'react';
import { Avatar } from '../parts/avatar.tsx';

/**
 * 製品の紹介に出す、ノートの見本。本物と同じクラスで組むので、本文の見た目を変えれば、ここも一緒に変わる。
 * 見本なので、どれも押せない。
 */

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="fact">
    <dt className="fact-name">{name}</dt>
    <dd>{children}</dd>
  </div>
);

const Ref = ({ children }: { children: ReactNode }) => <span className="ref">{children}</span>;

const Indented = ({ children }: { children: ReactNode }) => (
  <p className="indented" style={{ marginInlineStart: '1.5rem' }}>
    {children}
  </p>
);

/** AIの返事が届くときのひとまとまり。順に現れる。 */
const REPLY = [
  <Ref key="link">どんぐりと山猫</Ref>,
  'があります。',
  '11月8日に読んで、',
  'はがきの字が',
  '下手でかわいい、',
  'と書いていました。',
];

export function NoteSample({ hasAi }: { hasAi: boolean }) {
  return (
    <figure className="sheet public" aria-label="ノートの見本">
      <p className="name">注文の多い料理店</p>
      <dl className="fact-list">
        <Fact name="型">
          <Ref>本</Ref>
        </Fact>
        <Fact name="著者">
          <Ref>宮沢賢治</Ref>
        </Fact>
        <Fact name="読んだ日">2026-11-20</Fact>
      </dl>
      <div className="markdown">
        <p>
          山奥で見つけた西洋料理店の話。戸を開けるたびに
          <span className="bold">注文が増えていく</span>
          のに、二人は最後まで気づかない。
        </p>
        <p className="heading-2">気になったところ</p>
        <Indented>注文は、客ではなく、店が出している</Indented>
        <Indented>
          次の<Ref>読書会</Ref>で、どこで気づいたかを聞いてみたい
        </Indented>
        {hasAi && (
          <>
            <p className="asked">
              <span className="ref to-ai">@AI</span> 山猫が出てくる本、ほかにも読んだ？
            </p>
            <p className="indented reply" style={{ marginInlineStart: '1.5rem' }}>
              <span className="ref-figure">
                <Avatar name="AI" photoUrl={null} />
                <span className="reads">参考2件</span>
              </span>{' '}
              {REPLY.map((part, order) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: 並びが変わらない文字
                <span key={order} style={{ animationDelay: `${1.6 + order * 0.22}s` }}>
                  {part}
                </span>
              ))}
            </p>
          </>
        )}
      </div>
    </figure>
  );
}

const Caret = ({ hue, name }: { hue: number; name: string }) => (
  <span className="caret" data-hue={hue}>
    <span>{name}</span>
  </span>
);

const COMMANDS = [
  ['箇条書き', '- とスペース'],
  ['引用', '> とスペース'],
  ['大見出し', '# とスペース'],
  ['画像', 'URLを貼り付け'],
];

export const WritingSample = () => (
  <figure className="sheet public" aria-label="2人で同時に書いているノートの見本">
    <p className="name">読書会 12月</p>
    <div className="markdown">
      <p>
        20日14時、駅前の図書館で
        <Caret hue={4} name="たくや" />
      </p>
      <p>
        持ってくるもの：付せん、好きな一文
        <Caret hue={0} name="みさき" />
      </p>
      <p>/</p>
    </div>
    <div className="suggestions">
      {COMMANDS.map(([name, hint], order) => (
        <div key={name} data-chosen={order === 0 || undefined}>
          <span>{name}</span>
          <small>{hint}</small>
        </div>
      ))}
    </div>
  </figure>
);

const Listed = (props: { title: ReactNode; excerpt: string; date: string }) => (
  <li>
    <div className="line">
      <span className="body">
        {props.title}
        <small className="excerpt">{props.excerpt}</small>
      </span>
      <span className="meta">{props.date}</span>
    </div>
  </li>
);

export const LinkingSample = () => (
  <figure className="related" aria-label="ノートの下に並ぶ、つながっているノートの見本">
    <p className="related-title">このノートへのリンク</p>
    <ul className="lines">
      <Listed title="読書会 12月" excerpt="20日14時、駅前の図書館で" date="12月20日" />
    </ul>
    <p className="related-title">
      <Ref>宮沢賢治</Ref> <span className="meta">著者が同じ</span>
    </p>
    <ul className="lines">
      <Listed
        title="銀河鉄道の夜"
        excerpt="ジョバンニとカムパネルラが、夜の鉄道で旅をする"
        date="12月24日"
      />
      <Listed title="どんぐりと山猫" excerpt="はがきの字が、下手でかわいい" date="11月8日" />
    </ul>
  </figure>
);

// ---- 「本」の一覧 ----

/** 表紙の絵。人が入れた画像の代わりなので、画面の色とは別の色を使う。 */
const BOOKS = [
  {
    title: '銀河鉄道の夜',
    ground: '#17264a',
    ink: '#f3ead0',
    art: (
      <>
        <path d="M0 156Q56 140 120 88" fill="none" stroke="#8fa3cf" strokeWidth="1.5" />
        <path
          d="M22 141l12-4M42 134l12-5M62 125l12-6M82 113l11-7"
          stroke="#f5c95d"
          strokeWidth="7"
        />
        <path
          d="M20 30h2M46 16h2M14 78h2M52 62h2M34 104h2M66 92h2M96 140h2M70 152h2"
          stroke="#f3ead0"
          strokeWidth="2"
        />
      </>
    ),
  },
  {
    title: '檸檬',
    ground: '#e6dfcd',
    ink: '#35301f',
    art: (
      <path
        d="M14 128Q18 122 24 118Q38 92 66 96Q88 100 92 116Q98 118 98 124Q92 128 88 132Q74 154 48 150Q28 146 22 132Z"
        fill="#efc11f"
      />
    ),
  },
  {
    title: '羅生門',
    ground: '#8c2f24',
    ink: '#f6e6cf',
    art: (
      <path
        d="M4 96Q60 84 116 96L108 106H12ZM18 112H102V120H18ZM24 120H34V170H24ZM86 120H96V170H86ZM54 120H66V170H54Z"
        fill="#241310"
      />
    ),
  },
  {
    title: '注文の多い料理店',
    ground: '#1e493c',
    ink: '#f0e4c8',
    art: (
      <>
        <path d="M10 60H74V170H10Z" fill="#2c6352" />
        <path d="M20 78H66V170H20Z" fill="#3f8069" />
        <path d="M29 95H58V170H29Z" fill="#6ba488" />
        <path d="M37 112H51V170H37Z" fill="#f0e4c8" />
      </>
    ),
  },
  {
    title: 'どんぐりと山猫',
    ground: '#d79a35',
    ink: '#3b2410',
    art: (
      <>
        <path d="M22 118H62Q62 146 42 158Q22 146 22 118Z" fill="#8a5420" />
        <path d="M17 118Q18 98 42 97Q66 98 67 118ZM40 88H44V98H40Z" fill="#3b2410" />
      </>
    ),
  },
  {
    title: 'こころ',
    ground: '#cfd6da',
    ink: '#26313a',
    art: (
      <>
        <circle cx="44" cy="122" r="30" fill="#b9483c" />
        <circle cx="72" cy="122" r="30" fill="#2f4d66" fillOpacity="0.82" />
      </>
    ),
  },
];

export const ShelfSample = () => (
  <figure aria-label="型が「本」のノートの一覧の見本">
    <ul className="grid">
      {BOOKS.map(({ title, ground, ink, art }) => (
        <li key={title} className="card">
          <span className="card-title">{title}</span>
          <svg viewBox="0 0 120 170" aria-hidden="true">
            <path d="M0 0H120V170H0Z" fill={ground} />
            {art}
            <text x="100" y="14" fill={ink} fontSize="13" writingMode="vertical-rl">
              {title}
            </text>
          </svg>
        </li>
      ))}
    </ul>
  </figure>
);

// ---- AI ----

export const RewritingSample = () => (
  <figure className="sheet public" aria-label="AIが出した、文章の変更案の見本">
    <div className="markdown">
      <p>
        <span className="chosen">
          読書会は毎回とても楽しいのですが、時間がいつも足りなくなってしまうので、次からは最初に話すことを決めておくのがいいと思いました。
        </span>
      </p>
    </div>
    <div className="rewrite-panel">
      <p className="message">AIの変更案です。本文はまだ変わっていません</p>
      <div className="markdown">
        <p>読書会は、いつも時間が足りなくなる。次は、話すことを最初に決めておく。</p>
      </div>
      <div className="buttons">
        <span className="button">置き換える</span>
        <span className="button">下に挿入</span>
        <span className="button">キャンセル</span>
      </div>
    </div>
  </figure>
);

export const AgentSample = () => (
  <figure aria-label="AIに任せる指示と、できたノートの見本">
    <div className="sheet public">
      <p className="name">ふり返り係</p>
      <dl className="fact-list">
        <Fact name="種類">
          <span className="kind" data-kind="agent">
            エージェント
          </span>
        </Fact>
        <Fact name="いつ">毎週月曜9時</Fact>
      </dl>
      <div className="markdown">
        <p>
          先週書いたノートを読んで、続きを考えたいことを3つ選び、新しいノートにまとめてください。
        </p>
      </div>
    </div>
    <ul className="lines">
      <Listed
        title={
          <>
            先週のふり返り<span className="mark">仮</span>
          </>
        }
        excerpt="読書会で話すことを、最初に決めておく案が出ています"
        date="12月21日"
      />
    </ul>
  </figure>
);
