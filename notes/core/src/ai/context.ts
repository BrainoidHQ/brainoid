import {
  isTypeRelation,
  type NoteFacts,
  type NoteKind,
  type NoteSummary,
  type ProjectSummary,
} from '@brainoid/notes-contract';
import {
  CELL_BREAK,
  formatFacts,
  formatMarkdown,
  type Line,
  lineText,
  referencesOf,
  textLine,
  withFacts,
} from '@brainoid/notes-document';
import { type AskedDocument, readDocument } from '@brainoid/notes-document/server';
import type { Database } from '@brainoid/shared-server';
import { timed } from '@brainoid/shared-server';
import { loadDocument } from '../notes/content.ts';
import { findLinks } from '../notes/indexing.ts';
import { findNoteByTitle } from '../notes/notes.ts';
import { collectNotes, findRelated } from '../notes/related.ts';
import type { Model } from './model.ts';
import { TOKENS_PER_CHARACTER } from './talk.ts';

/**
 * AIに渡す文章を集める。順番は、いまのノート、型の説明、名前つきリンクの先、ただのリンクの先。
 * 量の上限に来たら、そこで止める。人が本文に書いたつながりが、そのまま「何を読むべきか」になる。
 */

/** 渡す文章の合計。日本語では、1文字がおよそ1トークンになる。 */
const TOTAL_CHARACTERS = 40_000;
/** ほかのノート1つから渡す量。続きが要れば、AIが自分で読みに行ける。 */
const NOTE_CHARACTERS = 8_000;
/** いまのノートから渡す量。超えたら、質問の近くを残す。 */
const OWN_CHARACTERS = 20_000;
const LINKED_NOTES = 30;
const LISTED_TITLES = 50;

/** 1回の上限のうち、最初に渡す文章に使ってよい割合。残りは、答えと、調べるのに使う。 */
const CONTEXT_SHARE = 0.45;
export const contextLimit = (cost: number, { price }: Model) =>
  Math.floor((cost * CONTEXT_SHARE) / (TOKENS_PER_CHARACTER * price.cacheWrite));

export interface Source {
  id: string;
  title: string;
  /** このノートと、どうつながっているか。 */
  relation: string;
  text: string;
  /** ノートのリンクになっているURL。 */
  urls: string[];
}

/**
 * クラスのノートに添える印。「著者」の欄の「[[人物]]」を、そのノートの著者のことだと取り違えないように。
 * 読み方は、prompt.tsに書く。
 */
export const kindLabel = (kind: NoteKind) => (kind === 'class' ? '（クラスの定義）' : '');

export interface AskedContext {
  title: string;
  kind: NoteKind;
  question: string;
  own: string;
  /** いまのノートの、リンクになっているURL。 */
  urls: string[];
  /** このノートを指しているノートの、タイトルだけの一覧。 */
  linkedFrom: string[];
  sources: Source[];
}

export async function gatherContext(
  db: Database,
  project: ProjectSummary,
  note: { id: string; title: string; kind: NoteKind },
  asked: AskedDocument,
  /** 渡してよい文字の数。モデルの料金で変わる。 */
  limit: number,
): Promise<AskedContext> {
  const own = describeOwn(asked);
  const linkedFrom = await listLinkedFrom(db, project, note.title);
  let left = Math.min(TOTAL_CHARACTERS, limit) - own.length - linkedFrom.join('').length;

  const sources: Source[] = [];
  const seen = new Set([note.id]);
  for (const { title, relation } of linksInOrder(asked.facts, asked.lines)) {
    if (left <= 0 || sources.length >= LINKED_NOTES) break;
    const target = await findNoteByTitle(db, project, title);
    if (!target || seen.has(target.id)) continue;
    seen.add(target.id);
    const { text, urls } = await readText(db, target.id, Math.min(left, NOTE_CHARACTERS));
    if (!text.trim()) continue;
    left -= text.length;
    sources.push({
      id: target.id,
      title: target.title,
      relation: `${relation}${kindLabel(target.kind)}`,
      text,
      urls,
    });
  }
  const question = asked.lines[asked.question];
  return {
    title: note.title,
    kind: note.kind,
    question: question ? lineText(question).replaceAll(CELL_BREAK, ' | ') : '',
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
export function linksInOrder(facts: NoteFacts, lines: readonly Line[]): ContextLink[] {
  const links = findLinks(facts, lines);
  const rank = (key: string) => (isTypeRelation(key) ? 0 : key ? 1 : 2);
  return links
    .toSorted((a, b) => rank(a.relationKey) - rank(b.relationKey) || a.position - b.position)
    .map(({ targetTitle: title, relationKey, relationName }) => ({
      title,
      relation: isTypeRelation(relationKey)
        ? 'このノートの型の説明'
        : relationName
          ? `「${relationName}」のリンク先`
          : 'リンク先',
    }));
}

export const REPLY_PLACE = '（ここに、あなたの返事が入ります）';

/** いまのノート。返事が入る場所に印を付け、長すぎるときは、その前後を残す。 */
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

/** ノートの欄と本文を、Markdownで読む。長ければ途中まで。 */
export async function readText(
  db: Database,
  noteId: string,
  limit: number,
): Promise<{ text: string; urls: string[] }> {
  const { document, seq } = await loadDocument(db, noteId);
  return timed(() => {
    const facts = document.facts();
    const lines = seq > 0 ? readDocument(document.encode()) : [];
    document.destroy();
    const text = formatFacts(facts, lines);
    return {
      text: text.length <= limit ? text : `${text.slice(0, limit)}\n（長いので、ここまで）`,
      urls: urlsOf(facts, lines),
    };
  });
}

/** 欄と本文の、リンクになっているURL。途中で切った文章から読むと、コードの中かどうかを取り違えるので、行から読む。 */
const urlsOf = (facts: NoteFacts, lines: readonly Line[]) =>
  referencesOf(withFacts(facts, lines)).links;

/** 本の一覧や、著者の本のように、ほかのノートから集まるつながり。中身が要れば、AIが読みに行く。 */
export async function listLinkedFrom(
  db: Database,
  project: ProjectSummary,
  title: string,
): Promise<string[]> {
  const { linking, collected } = await findRelated(db, project, title, false);
  const list = (notes: readonly NoteSummary[]) =>
    notes
      .slice(0, LISTED_TITLES)
      .map((note) => `[[${note.title}]]`)
      .join(' ');
  const groups = linking.map(({ relation, notes, total }) => {
    const name = relation ? `「${relation}」としてこのノートを指すノート` : 'このノートへのリンク';
    return `${name}（${total}）：${list(notes)}`;
  });
  if (!collected) return groups;
  const { kind, groups: members, total } = await collectNotes(db, project, title, '');
  const notes = new Map(members.flatMap((group) => group.notes.map((note) => [note.id, note])));
  const name = kind === 'type' ? `「${title}」のノート` : `「${title}」が書かれたノート`;
  return [`${name}（${total}）：${list([...notes.values()])}`, ...groups];
}
