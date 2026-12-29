import { type ReferenceTarget, scanReferences } from '@brainoid/document';

/** 1つの頼みごとの中で、Webを検索してよい数。 */
export const SEARCHES_MAX = 3;

const TITLE_MAX = 60;

export interface WebSource {
  url: string;
  title: string | null;
}

/**
 * AIが書いてよいURLと、Webで調べたことの出典。
 *
 * 書いてよいのは、ノートのリンクと、検索で見つかったURLだけ。記憶で書いた存在しない出典と、
 * 読んだ記事に仕込まれた命令に従って、ノートの中身を載せたURLを書くことを防ぐ。
 */
export class SeenUrls {
  private readonly seen = new Set<string>();
  private readonly cited = new Map<string, WebSource>();

  /**
   * ノートのリンクか、Webで見つかったURL。
   * コードの中のURLは、AIが自由に書けるので、ノートにあってもここには入れない（context.ts）。
   */
  learn(urls: readonly string[]): void {
    // # から後ろは、外すだけなら、中身を足したことにならない。
    for (const url of urls) this.seen.add(normalize(url)).add(pageOf(url));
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

/** 題名は外のサイトが決めた文字なので、リンクやメンションとして読まれる記号は落とす。 */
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
