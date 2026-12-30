import {
  isTypeRelation,
  type PageFacts,
  type PageKind,
  type PageSummary,
  type ProjectSummary,
} from '@brainoid/contract';
import {
  formatFacts,
  formatMarkdown,
  type Line,
  lineText,
  referencesOf,
  textLine,
  withFacts,
} from '@brainoid/document';
import { type AskedDocument, readDocument } from '@brainoid/document/server';
import type { Database } from '../db/client.ts';
import { loadDocument } from '../pages/content.ts';
import { findLinks } from '../pages/indexing.ts';
import { findPageByTitle } from '../pages/pages.ts';
import { collectPages, findRelated } from '../pages/related.ts';
import type { Model } from './model.ts';
import { TOKENS_PER_CHARACTER } from './talk.ts';

/**
 * AIに渡す文章を集める。順番は、いまのページ、型の説明、名前つきリンクの先、ただのリンクの先。
 * 量の上限に来たら、そこで止める。人が本文に書いたつながりが、そのまま「何を読むべきか」になる。
 */

/** 渡す文章の合計。日本語では、1文字がおよそ1トークンになる。 */
const TOTAL_CHARACTERS = 40_000;
/** ほかのページ1つから渡す量。続きが要れば、AIが自分で読みに行ける。 */
const PAGE_CHARACTERS = 8_000;
/** いまのページから渡す量。超えたら、質問の近くを残す。 */
const OWN_CHARACTERS = 20_000;
const LINKED_PAGES = 30;
const LISTED_TITLES = 50;

/** 1回の上限のうち、最初に渡す文章に使ってよい割合。残りは、答えと、調べるのに使う。 */
const CONTEXT_SHARE = 0.45;
export const contextLimit = (cost: number, { price }: Model) =>
  Math.floor((cost * CONTEXT_SHARE) / (TOKENS_PER_CHARACTER * price.cacheWrite));

export interface Source {
  id: string;
  title: string;
  /** このページと、どうつながっているか。 */
  relation: string;
  text: string;
  /** ページのリンクになっているURL。 */
  urls: string[];
}

/**
 * クラスのページに添える印。「著者」の欄の「[[人物]]」を、そのページの著者のことだと取り違えないように。
 * 読み方は、prompt.tsに書く。
 */
export const kindNote = (kind: PageKind) => (kind === 'class' ? '（クラスの定義）' : '');

export interface AskedContext {
  title: string;
  kind: PageKind;
  question: string;
  own: string;
  /** いまのページの、リンクになっているURL。 */
  urls: string[];
  /** このページを指しているページの、タイトルだけの一覧。 */
  linkedFrom: string[];
  sources: Source[];
}

export async function gatherContext(
  db: Database,
  project: ProjectSummary,
  page: { id: string; title: string; kind: PageKind },
  asked: AskedDocument,
  /** 渡してよい文字の数。モデルの料金で変わる。 */
  limit: number,
): Promise<AskedContext> {
  const own = describeOwn(asked);
  const linkedFrom = await listLinkedFrom(db, project, page.title);
  let left = Math.min(TOTAL_CHARACTERS, limit) - own.length - linkedFrom.join('').length;

  const sources: Source[] = [];
  const seen = new Set([page.id]);
  for (const { title, relation } of linksInOrder(asked.facts, asked.lines)) {
    if (left <= 0 || sources.length >= LINKED_PAGES) break;
    const target = await findPageByTitle(db, project, title);
    if (!target || seen.has(target.id)) continue;
    seen.add(target.id);
    const { text, urls } = await readText(db, target.id, Math.min(left, PAGE_CHARACTERS));
    if (!text.trim()) continue;
    left -= text.length;
    sources.push({
      id: target.id,
      title: target.title,
      relation: `${relation}${kindNote(target.kind)}`,
      text,
      urls,
    });
  }
  const question = asked.lines[asked.question];
  return {
    title: page.title,
    kind: page.kind,
    question: question ? lineText(question) : '',
    own,
    urls: urlsOf(asked.facts, asked.lines),
    linkedFrom,
    sources,
  };
}

interface ContextLink {
  title: string;
  relation: string;
}

/** 欄と本文に書かれたリンクを、AIに渡す順に並べる。 */
export function linksInOrder(facts: PageFacts, lines: readonly Line[]): ContextLink[] {
  const links = findLinks(facts, lines);
  const rank = (key: string) => (isTypeRelation(key) ? 0 : key ? 1 : 2);
  return links
    .toSorted((a, b) => rank(a.relationKey) - rank(b.relationKey) || a.position - b.position)
    .map(({ targetTitle: title, relationKey, relationName }) => ({
      title,
      relation: isTypeRelation(relationKey)
        ? 'このページの型の説明'
        : relationName
          ? `「${relationName}」のリンク先`
          : 'リンク先',
    }));
}

export const REPLY_PLACE = '（ここに、あなたの返事が入ります）';

/** いまのページ。返事が入る場所に印を付け、長すぎるときは、その前後を残す。 */
function describeOwn({ facts, lines, question, reply }: AskedDocument): string {
  const place = (part: readonly Line[]) =>
    withFacts(
      facts,
      part.map((line, index) => (index === reply ? textLine(REPLY_PLACE, line.indent) : line)),
    );
  const text = formatMarkdown(place(lines));
  if (text.length <= OWN_CHARACTERS) return text;
  const center = formatMarkdown(place(lines.slice(0, Math.max(question, 0)))).length;
  // 質問は、上に書いたことについて聞いていることが多い。上を多めに残す。
  const from = Math.max(0, Math.min(center - OWN_CHARACTERS * 0.7, text.length - OWN_CHARACTERS));
  const part = text.slice(from, from + OWN_CHARACTERS);
  return `${from > 0 ? '（前略）\n' : ''}${part}${from + OWN_CHARACTERS < text.length ? '\n（後略）' : ''}`;
}

/** ページの欄と本文を、Markdownで読む。長ければ途中まで。 */
export async function readText(
  db: Database,
  pageId: string,
  limit: number,
): Promise<{ text: string; urls: string[] }> {
  const { document, seq } = await loadDocument(db, pageId);
  const facts = document.facts();
  const lines = seq > 0 ? readDocument(document.encode()) : [];
  document.destroy();
  const text = formatFacts(facts, lines);
  return {
    text: text.length <= limit ? text : `${text.slice(0, limit)}\n（長いので、ここまで）`,
    urls: urlsOf(facts, lines),
  };
}

/** 欄と本文の、リンクになっているURL。途中で切った文章から読むと、コードの中かどうかを取り違えるので、行から読む。 */
const urlsOf = (facts: PageFacts, lines: readonly Line[]) =>
  referencesOf(withFacts(facts, lines)).links;

/** 本の一覧や、著者の本のように、ほかのページから集まるつながり。中身が要れば、AIが読みに行く。 */
export async function listLinkedFrom(
  db: Database,
  project: ProjectSummary,
  title: string,
): Promise<string[]> {
  const { linking, collected } = await findRelated(db, project, title, false);
  const list = (pages: readonly PageSummary[]) =>
    pages
      .slice(0, LISTED_TITLES)
      .map((page) => `[[${page.title}]]`)
      .join(' ');
  const groups = linking.map(({ relation, pages, total }) => {
    const name = relation ? `「${relation}」としてこのページを指すページ` : 'このページへのリンク';
    return `${name}（${total}）：${list(pages)}`;
  });
  if (!collected) return groups;
  const { kind, groups: members, total } = await collectPages(db, project, title, '');
  const pages = new Map(members.flatMap((group) => group.pages.map((page) => [page.id, page])));
  const name = kind === 'type' ? `「${title}」のページ` : `「${title}」が書かれたページ`;
  return [`${name}（${total}）：${list([...pages.values()])}`, ...groups];
}
