import {
  AGENT_PAGES_MAX,
  type ProjectSummary,
  pageTitleSchema,
  SCHEDULE_EXAMPLES,
  SCHEDULE_TIMES_MAX,
} from '@brainoid/contract';
import {
  formatMarkdown,
  parseMarkdown,
  referencesOf,
  scanReferences,
  scanUrls,
  tidyAgentLines,
  withoutLinks,
} from '@brainoid/document';
import type { Database } from '../db/client.ts';
import { findPageByTitle, listPages } from '../pages/pages.ts';
import { createProvisionalPage } from '../pages/provisional.ts';
import type { Tool, ToolCall } from './model.ts';
import { clean, TOOLS } from './prompt.ts';
import type { Run } from './runs.ts';
import { suggestLink } from './suggestions.ts';
import { readWithTool, type ToolOutcome, textOf } from './tools.ts';

const BODY_MAX = 20_000;
const SUGGESTIONS_MAX = 20;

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
];

/** 動くきっかけ。増やしたり減らしたりしたら、ここも直す。 */
const AGENT_TRIGGERS = `- 「いつ」の欄に書いた時刻。書けるのは${SCHEDULE_EXAMPLES}のような形だけで、1日に${SCHEDULE_TIMES_MAX}回まで
- 所有者が「今すぐ実行」を押したとき
- だれかが、ページの中のメンションで頼んだとき
- ほかのできごと（ページが増えた、書き換えられた、など）では動かない`;

/** 道具の説明だけではわからない、できないこと。守らせているコードを変えたら、ここも直す。 */
const describeLimits = (
  webSearch: boolean,
) => `- いまあるページは、本文も、タイトルも、プロパティも変えられない。消すこともできない。つながりの提案だけは、いまあるページにも出せる
- 1回に作れるページは${AGENT_PAGES_MAX}まで、提案は${SUGGESTIONS_MAX}まで
- 作るページの種類は、いつも「ページ」。エージェントやクラスは作れない
- 画像は入れられない。画像のURLは、ただのリンクになる
- 読めるのは、このプロジェクトのページの文章だけ。ほかのプロジェクト、画像やファイルの中身は読めない
- ${webSearch ? 'Webは検索できるが、読めるのは検索結果の抜粋だけ。決まったURLを開いたり、記事の全文を読んだりはできない' : 'Webは調べられない'}
- メール、チャット、カレンダーなど、外のサービスは使えない。人に知らせを送ることもできない`;

/**
 * エージェントにできることの全部。指示に、できないことが書かれていないかを確かめるのに使う（checking.ts）。
 * 1文字でも変わると、前に確かめた結果は使われなくなり、もう一度確かめる。
 */
export const describeAgent = (webSearch: boolean): string =>
  [
    `動くきっかけ\n${AGENT_TRIGGERS}`,
    `使える道具\n${AGENT_TOOLS.map(({ name, description }) => `- ${name}：${description}`).join('\n')}`,
    `できないこと\n${describeLimits(webSearch)}`,
  ].join('\n\n');

/**
 * エージェントの手。できるのは、読むこと、新しい仮のページを作ること、つながりを提案することだけ。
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
  created = 0;
  suggested = 0;

  constructor(db: Database, project: ProjectSummary, run: Run) {
    this.db = db;
    this.project = project;
    this.run = run;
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
    const { urls, outside } = referencesOf(lines);
    if (outside.length) return 'ほかのプロジェクトのページには、リンクできません。';
    const written = [...scanUrls(title).map(({ url }) => url), ...urls];
    const unknown = written.filter((url) => !this.urls.has(normalize(url)));
    if (unknown.length) {
      // 記憶で書いた、存在しない出典を防ぐ。ノートの中身を載せたURLで持ち出すことも防ぐ。
      return `検索結果や読んだページにないURLは書けません（# から後ろも、同じにしてください）：${unknown.join(' ')}`;
    }
    const existing = await findPageByTitle(this.db, this.project, title);
    const exists = `「${title}」は、すでにあります。書き換えることはできないので、別のタイトルにしてください。`;
    if (existing) return exists;
    const pageId = await createProvisionalPage(this.db, this.project.id, this.run.id, title, lines);
    if (!pageId) return exists;
    this.created++;
    return `「${title}」を作りました。`;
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
