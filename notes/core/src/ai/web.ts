import { fileIdOf, type ReferenceTarget, scanReferences } from '@brainoid/notes-document';
import type { Model, StartOptions, Tool } from './model.ts';

/** 1つの頼みごとの中で、Webを検索してよい数。 */
export const SEARCHES_MAX = 3;
/** 1つの頼みごとの中で、記事を丸ごと読んでよい数。 */
export const READS_MAX = 2;
/** 記事1つから読む量（トークン）。長い記事は、ここで切れる。 */
const READ_TOKENS_MAX = 20_000;
/** モデルの側が断る、URLの長さ。 */
const URL_MAX = 250;

const TITLE_MAX = 60;

/** ノートに書かれたURLを、AIが読みに行けるようにする道具。許すのは SeenUrls.allow で決める。 */
export const ALLOW_URL: Tool = {
  name: 'allow_url',
  description:
    'ノートに書かれているURLを、web_fetch で読めるようにする。ノートのURLを読むときは、web_fetch の前に必ず呼ぶ。web_search で見つけたURLには要らない。',
  input: { url: 'ノートに書かれているとおりのURL。' },
};

/** Webの調べ方。モデルに記事を読む機能がなければ、検索だけになる。 */
export const webFor = (
  { canReadArticles }: Model,
  timeZone: string,
): Pick<StartOptions, 'webSearch' | 'webReading'> => ({
  webSearch: { maxUses: SEARCHES_MAX, timeZone },
  ...(canReadArticles
    ? { webReading: { maxUses: READS_MAX, maxTokens: READ_TOKENS_MAX, permit: ALLOW_URL } }
    : {}),
});

export interface WebSource {
  url: string;
  title: string | null;
}

/**
 * AIが書いてよいURL、開いてよいURLと、Webで調べたことの出典。
 *
 * 読んだ記事に仕込まれた命令に従って、ノートの中身を載せたURLを書いたり開いたりすると、中身が外に出る。
 * だから、AIが組み立てたURLは、どちらにも使わせない。記憶で書いた、存在しない出典も防げる。
 * どちらに使えるのも、ノートのリンクと、検索で見つかったURLだけ。記事の中のリンクは、記事を書いた人が
 * 好きなだけ並べられるので、入れない。開くほうの検索結果は、モデルの側が確かめる（claude.ts）。
 */
export class SeenUrls {
  private readonly seen = new Set<string>();
  /** ノートのリンク。コードの中の文字はAIも自由に書けるので、入れない（context.ts）。 */
  private readonly noted = new Map<string, string>();
  private readonly cited = new Map<string, WebSource>();

  /** ノートのリンクになっているURL。 */
  learnNoted(urls: readonly string[]): void {
    this.learn(urls);
    // 入れた画像の場所は、外からは開けない。
    for (const url of urls) if (!fileIdOf(url)) this.noted.set(pageOf(url), url);
  }

  /** Webで見つかったURL。 */
  learn(urls: readonly string[]): void {
    // # から後ろは、外すだけなら、中身を足したことにならない。
    for (const url of urls) this.seen.add(normalize(url)).add(pageOf(url));
  }

  /**
   * allow_url の答え。ここに書いたURLだけを、モデルの側が開く。
   * AIが渡してきた文字は返さず、ノートにあるほうを返す。
   */
  allow(url: string): string {
    const noted = this.noted.get(pageOf(url));
    if (!noted) return 'このURLは、読んだノートのどこにも、リンクとして書かれていません。';
    const opened = noted.replace(/#.*$/, '');
    if (opened.length > URL_MAX) return 'URLが長すぎて、読めません。';
    return `読めるようにしました。web_fetch に、次のURLをそのまま渡してください：${opened}`;
  }

  has(url: string): boolean {
    return this.seen.has(normalize(url));
  }

  isUnseen(target: ReferenceTarget): boolean {
    return (target.kind === 'url' || target.kind === 'image') && !this.has(target.url);
  }

  /** AIが、文章のもとにしたと示したページ。 */
  cite(source: WebSource): void {
    const key = pageOf(source.url);
    this.learn([source.url]);
    if (!this.cited.has(key)) this.cited.set(key, source);
  }

  /** これまでの文章を捨てて、書き直す。 */
  forgetCited(): void {
    this.cited.clear();
  }

  /** もとにしたのに、文章の中にURLが書かれていないページを、最後に添える行にする。なければ空。 */
  creditsFor(text: string): string {
    const written = new Set(urlsIn(text).map(pageOf));
    const links = [...this.cited]
      .filter(([key]) => !written.has(key))
      .map(([, source]) => linkTo(source));
    return links.length ? `出典：${links.join('、')}` : '';
  }
}

const urlsIn = (text: string) =>
  scanReferences(text).flatMap(({ target }) =>
    target.kind === 'url' || target.kind === 'image' ? [target.url] : [],
  );

/** 題名は外部のサイトが決めた文字なので、リンクやメンションとして読まれる記号は落とす。 */
function linkTo({ url, title }: WebSource): string {
  const words = (title ?? '').replace(/[[\]()*_`~\\@＠\s]+/g, ' ').trim();
  const name = [...words].slice(0, TITLE_MAX).join('') || new URL(url).hostname;
  return `[${name}](${encode(url)})`;
}

/** 本文でリンクと読める文字だけにする。 */
const encode = (url: string) => new URL(url).href.replaceAll('(', '%28').replaceAll(')', '%29');

/**
 * 末尾の / と、かっこの書き方の違いは、同じURLとみなす。
 * # から後ろは、開いた先のページのプログラムに読めるので、違えば別のURLとして扱う。
 */
function normalize(source: string): string {
  try {
    const [, page = '', hash = ''] = encode(source).match(/^([^#]*?)\/?(#.*)?$/) ?? [];
    return page + hash;
  } catch {
    return source;
  }
}

/** # から後ろを外したURL。 */
const pageOf = (url: string) => normalize(url).replace(/#.*$/, '');
