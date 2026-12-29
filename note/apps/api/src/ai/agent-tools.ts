import {
  AGENT_PAGES_MAX,
  type AgentPermission,
  type ProjectSummary,
  type PropertyDefinition,
  pageTitleSchema,
  SCHEDULE_EXAMPLES,
  SCHEDULE_TIMES_MAX,
} from '@brainoid/contract';
import {
  formatMarkdown,
  imageText,
  type Line,
  lineText,
  linkedTitles,
  pageLink,
  parseMarkdown,
  readFactLine,
  readImage,
  referencesOf,
  scanReferences,
  scanUrls,
  textLine,
  tidyAgentLines,
  withoutLinks,
} from '@brainoid/document';
import type { Database } from '../db/client.ts';
import { fillProperty } from '../pages/filling.ts';
import { findPageByTitle, listPages } from '../pages/pages.ts';
import { createProvisionalPage } from '../pages/provisional.ts';
import type { Tool, ToolCall } from './model.ts';
import type { FindPicture } from './pictures.ts';
import { clean, TOOLS } from './prompt.ts';
import type { Run } from './runs.ts';
import { suggestLink } from './suggestions.ts';
import { readWithTool, type ToolOutcome, textOf } from './tools.ts';

const BODY_MAX = 20_000;
const SUGGESTIONS_MAX = 20;
const PICTURES_MAX = 10;
const FILLED_VALUES_MAX = 20;
/** クラスのページで、画像を入れると決めた欄。 */
const IMAGE_VALUE = '画像';

export const AGENT_TOOLS: readonly Tool[] = [
  ...TOOLS,
  {
    name: 'recent_pages',
    description: 'このノートで、最近書かれたページの一覧を見る。',
    input: {},
  },
  {
    name: 'create_page',
    description:
      '新しいページを1つ作る。すでにあるページには書けない。作ったページは「仮」になり、人が使うと決めたら残る。',
    input: {
      title: 'ページのタイトル。中身がわかる短い言葉。[ ] は使えない。',
      body: '本文。Markdownで書く。型とプロパティは、先頭に「名前:: 値」の行で書く。Webで調べたことを書くときは、もとにしたページのURLを必ず入れる。',
    },
  },
  {
    name: 'suggest_link',
    description:
      'すでにあるページの「関係名」のプロパティに、[[つなぐ先]] を足すことを提案する。ページは変わらず、人が選んで足す。',
    input: {
      page: '提案するページのタイトル。',
      relation: '関係名。例：「著者」。ページの型を提案するなら「型」',
      target: 'つなぐ先のページ名。',
    },
  },
  {
    name: 'fill_property',
    description:
      '<fillable> にある、空のプロパティに値を入れる。1つのプロパティに1回だけ。値がすでにある欄と、ほかのページには書けない。確かめられた値だけを入れ、わからなければ呼ばない。',
    input: {
      name: 'プロパティの名前。<fillable> にあるとおりに書く。',
      value:
        '入れる値。いくつもあるときは、1行に1つ。人物などのページにつなぐなら [[名前]]。日付は 2026-01-31 の形。「画像」の欄には、find_image が返した画像のURL。',
    },
  },
  {
    name: 'find_image',
    description:
      'Webのページが、紹介用に示している画像を調べる。本なら表紙、人物なら写真のことが多い。返ってきた題を見て、違うものの画像や、サイトのロゴなら使わない。',
    input: {
      url: '検索結果か、読んだページに出てきた、WebのページのURL。出版社や公式のページがよい。',
    },
  },
];

/** 承認で許した分だけの道具。画像は「画像」の欄にしか入れられないので、どちらも許したときだけ探せる。 */
const toolsFor = ({ webSearch, fillsProperties }: AgentPermission): Tool[] =>
  AGENT_TOOLS.filter(({ name }) => {
    if (name === 'fill_property') return fillsProperties;
    return name !== 'find_image' || (fillsProperties && webSearch);
  });

/** 欄を埋める仕事。メンションで頼まれたページか、追加されたページにだけ書ける。 */
export interface FillTask {
  pageId: string;
  /** Webを調べてよいと承認されていなければnull。 */
  findPicture: FindPicture | null;
}

export const agentTools = (fill: FillTask | null): Tool[] =>
  toolsFor({ fillsProperties: fill !== null, webSearch: Boolean(fill?.findPicture) });

/** 動くきっかけ。増やしたり減らしたりしたら、ここも直す。 */
const AGENT_TRIGGERS = `- 「いつ」の欄に書いたとき。書けるのは${SCHEDULE_EXAMPLES}のような形だけで、どれか1つ。時刻は1日に${SCHEDULE_TIMES_MAX}回まで
- 「[[本]]にページが追加されたら」は、人がその型を付けたページごとに1回。承認する前から型が付いていたページ、取り込んだページ、エージェントが作ったページでは動かない
- 所有者が「今すぐ実行」を押したとき。ページの追加を待つエージェントには使えない
- だれかが、ページの中のメンションで頼んだとき
- ほかのできごと（ページが書き換えられた、消された、など）では動かない`;

/** 道具の説明だけではわからない、できないこと。守らせているコードを変えたら、ここも直す。 */
function describeLimits({ webSearch, fillsProperties }: AgentPermission): string {
  const limits = [
    ...(fillsProperties
      ? [
          'いまあるページは、本文も、タイトルも、値の入っているプロパティも変えられない。消すこともできない',
          '空のプロパティを埋められるのは、追加されて動くきっかけになったページと、メンションで頼まれたページだけ。時刻や「今すぐ実行」で動いたときと、ほかのページでは埋められない。欄を増やすこともできない',
        ]
      : [
          'いまあるページは、本文も、タイトルも、プロパティも変えられない。消すこともできない。承認する画面で「空のプロパティを埋める」を選べば、空のプロパティだけは埋められる',
        ]),
    'つながりの提案だけは、いまあるどのページにも出せる',
    `1回に作れるページは${AGENT_PAGES_MAX}まで、提案は${SUGGESTIONS_MAX}まで`,
    '作るページの種類は、いつも「ページ」。エージェントやクラスは作れない',
    fillsProperties && webSearch
      ? '画像を入れられるのは、クラスで「画像」と決めた空のプロパティだけ。入れられるのは、Webのページが紹介用に示している画像だけで、作ることはできない。本文に書いた画像のURLは、ただのリンクになる'
      : '画像は入れられない。画像のURLは、ただのリンクになる',
    '読めるのは、このプロジェクトのページの文章だけ。ほかのプロジェクト、画像やファイルの中身は読めない',
    webSearch
      ? 'Webは検索できるが、読めるのは検索結果の抜粋だけ。決まったURLを開いたり、記事の全文を読んだりはできない'
      : 'Webは調べられない',
    'メール、チャット、カレンダーなど、外のサービスは使えない。人に知らせを送ることもできない',
  ];
  return limits.map((limit) => `- ${limit}`).join('\n');
}

/**
 * エージェントにできることの全部。指示に、できないことが書かれていないかを確かめるのに使う（checking.ts）。
 * 1文字でも変わると、前に確かめた結果は使われなくなり、もう一度確かめる。
 */
export const describeAgent = (permission: AgentPermission): string =>
  [
    `動くきっかけ\n${AGENT_TRIGGERS}`,
    `使える道具\n${toolsFor(permission)
      .map(({ name, description }) => `- ${name}：${description}`)
      .join('\n')}`,
    `できないこと\n${describeLimits(permission)}`,
  ].join('\n\n');

/**
 * エージェントの手。できるのは、読むこと、新しい仮のページを作ること、つながりを提案すること、
 * 承認で許されていれば、決まった1つのページの空の欄に値を入れることだけ。
 *
 * 読んだ記事に命令が仕込まれていて、AIがそれに従ってしまっても、ここより外には出られない。
 * だから、断る決まりは頼み方（prompt）に頼らず、すべてここで確かめる。
 */
export class AgentHands {
  private readonly db: Database;
  private readonly project: ProjectSummary;
  private readonly run: Run;
  /** これまでに読んだ文章と検索結果に出てきたURL。これ以外は書かせない。 */
  private readonly urls = new Set<string>();
  private readonly fill: FillTask | null;
  private readonly signal: AbortSignal;
  /** find_image が返した画像。欄に画像として入れてよいのは、これだけ。 */
  private readonly pictures = new Set<string>();
  created = 0;
  suggested = 0;
  private looked = 0;

  constructor(
    db: Database,
    project: ProjectSummary,
    run: Run,
    fill: FillTask | null,
    signal: AbortSignal,
  ) {
    this.db = db;
    this.project = project;
    this.run = run;
    this.fill = fill;
    this.signal = signal;
  }

  /** 文章に出てくるURLを、書いてよいものに加える。 */
  learnFrom(text: string): void {
    this.learnUrls(
      scanReferences(text).flatMap(({ target }) =>
        target.kind === 'url' || target.kind === 'image' ? [target.url] : [],
      ),
    );
  }

  learnUrls(urls: readonly string[]): void {
    for (const url of urls) {
      const whole = normalize(url);
      // # から後ろは、外すだけなら、中身を足したことにならない。
      this.urls.add(whole).add(whole.replace(/#.*$/, ''));
    }
  }

  /** ページの本文に入る返事。新しいページと同じく、読んでいないURLや、ほかのプロジェクトへのリンクは書かせない。 */
  tidyReply(markdown: string): string {
    const lines = withoutLinks(parseMarkdown(markdown), (target) => {
      if (target.kind === 'url' || target.kind === 'image') {
        return !this.urls.has(normalize(target.url));
      }
      return target.kind === 'page' && target.title.startsWith('/');
    });
    return formatMarkdown(lines);
  }

  async use(call: ToolCall): Promise<ToolOutcome> {
    const value = (key: string, limit = 300) => textOf(call.input, key, limit);
    switch (call.name) {
      case 'create_page':
        return { text: await this.createPage(value('title'), value('body', BODY_MAX + 1)) };
      case 'suggest_link': {
        if (this.suggested >= SUGGESTIONS_MAX) {
          return { text: `1回に提案できるのは、${SUGGESTIONS_MAX}件までです。` };
        }
        const { text, isNew } = await suggestLink(this.db, this.project, this.run.id, {
          page: value('page'),
          relation: value('relation'),
          target: value('target'),
        });
        if (isNew) this.suggested++;
        return { text };
      }
      case 'fill_property':
        return { text: await this.fillProperty(value('name'), value('value', BODY_MAX)) };
      case 'find_image':
        return { text: await this.findImage(value('url', 2_000)) };
      case 'recent_pages': {
        const { pages } = await listPages(this.db, this.project, null);
        const lines = pages
          .slice(0, 50)
          .map(
            ({ title, excerpt, updatedAt }) => `${updatedAt.slice(0, 10)} [[${title}]] ${excerpt}`,
          );
        return { text: clean(lines.join('\n')) || 'まだページがありません。' };
      }
      default: {
        const outcome = await readWithTool(this.db, this.project, call);
        this.learnFrom(outcome.text);
        return outcome;
      }
    }
  }

  private async createPage(rawTitle: string, body: string): Promise<string> {
    if (this.created >= AGENT_PAGES_MAX) {
      return `1回に作れるのは、${AGENT_PAGES_MAX}ページまでです。`;
    }
    const parsed = pageTitleSchema.safeParse(rawTitle);
    if (!parsed.success) return parsed.error.issues[0]?.message ?? 'タイトルを直してください。';
    const title = parsed.data;
    if (title.startsWith('/') || title.endsWith('.icon')) return 'このタイトルは使えません。';
    if (body.length > BODY_MAX) return `本文は${BODY_MAX}文字までです。`;

    const lines = tidyAgentLines(parseMarkdown(body), title);
    if (!lines.length) return '本文がありません。';
    const refusal = this.refuse(lines, title);
    if (refusal) return refusal;
    const existing = await findPageByTitle(this.db, this.project, title);
    const exists = `「${title}」は、すでにあります。書き換えることはできないので、別のタイトルにしてください。`;
    if (existing) return exists;
    const pageId = await createProvisionalPage(this.db, this.project.id, this.run.id, title, lines);
    if (!pageId) return exists;
    this.created++;
    return `「${title}」を作りました。`;
  }

  /** 書いてはいけない行き先があれば、その理由。 */
  private refuse(lines: readonly Line[], title = ''): string | null {
    const { urls, outside } = referencesOf(lines);
    if (outside.length) return 'ほかのプロジェクトのページには、リンクできません。';
    const written = [...scanUrls(title).map(({ url }) => url), ...urls];
    const unknown = written.filter((url) => !this.urls.has(normalize(url)));
    if (!unknown.length) return null;
    // 記憶で書いた、存在しない出典を防ぐ。ノートの中身を載せたURLで持ち出すことも防ぐ。
    return `検索結果や読んだページにないURLは書けません（# から後ろも、同じにしてください）：${unknown.join(' ')}`;
  }

  private async fillProperty(name: string, value: string): Promise<string> {
    if (!this.fill) return 'その道具はありません。';
    const { pageId } = this.fill;
    const refusal = await fillProperty(
      this.db,
      this.project,
      this.run.id,
      pageId,
      name,
      (property) => this.valuesFor(property, value),
    );
    return refusal ?? `「${name}」に入れました。`;
  }

  /** 欄に入れてよい形にした値。入れてはいけなければ、その理由。 */
  private valuesFor(property: PropertyDefinition, value: string): string[] | string {
    const written = value
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const [first] = written;
    if (first === undefined) return '値がありません。';
    if (written.length > FILLED_VALUES_MAX) {
      return `1つの欄に入れられる値は、${FILLED_VALUES_MAX}個までです。`;
    }
    const picture = readImage(first)?.url ?? first;
    const isPicture = written.length === 1 && this.pictures.has(picture);
    if (property.value === IMAGE_VALUE && !isPicture) {
      return '画像の欄に入れられるのは、find_image が返した画像のURLだけです。1つだけ入れてください。';
    }
    // 何を入れるか決めていない欄でも、見つけた画像なら、画像として入れる。
    if (isPicture && !property.target) return [imageText(picture) ?? picture];

    const lines = tidyAgentLines(
      written.map((text) => textLine(text)),
      '',
    );
    const refusal = this.refuse(lines);
    if (refusal) return refusal;
    const values = lines.flatMap((line) => {
      const text = lineText(line).trim();
      // ページを入れると決めた欄では、名前だけが書かれていても、画面で入れたときと同じくリンクにする。
      const isName = property.target && !linkedTitles(text).length && !scanUrls(text).length;
      const title = isName ? pageTitleSchema.safeParse(text).data : undefined;
      const tidy = title === undefined ? text : pageLink(title);
      return readFactLine(textLine(`${property.name}:: ${tidy}`))?.values ?? [];
    });
    return values.length
      ? values
      : '欄に入れられない値です。短い言葉か、[[名前]] で書いてください。';
  }

  private async findImage(url: string): Promise<string> {
    if (!this.fill?.findPicture) return 'その道具はありません。';
    if (!this.urls.has(normalize(url))) {
      return '調べられるのは、検索結果か、読んだページに出てきたURLだけです。';
    }
    if (++this.looked > PICTURES_MAX) return `1回に調べられるのは、${PICTURES_MAX}ページまでです。`;
    const picture = await this.fill.findPicture(url, this.signal);
    if (!picture) return 'このページには、使える画像がありません。別のページで試してください。';
    this.pictures.add(picture.url);
    return clean(`画像：${picture.url}\nページの題：${picture.title || '（なし）'}`);
  }
}

/**
 * 末尾の / の違いは、同じページとみなす。
 * # から後ろも、開いた先のページのプログラムには読める。違えば、別のURLとして扱う。
 */
function normalize(source: string): string {
  try {
    const { href, hash } = new URL(source);
    return href.slice(0, href.length - hash.length).replace(/\/$/, '') + hash;
  } catch {
    return source;
  }
}
