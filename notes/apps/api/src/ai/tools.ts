import type { ProjectSummary } from '@brainoid/contract';
import type { Database } from '../db/client.ts';
import { findPageByTitle, listPages } from '../pages/pages.ts';
import { searchPages } from '../pages/search.ts';
import { kindNote, listLinkedFrom, readText } from './context.ts';
import type { ToolCall } from './model.ts';
import { clean, RECENT_PAGES } from './prompt.ts';

export interface ToolOutcome {
  text: string;
  /** 読んだページのIDと、リンクになっているURL。 */
  read?: string;
  urls?: string[];
}

const RESULTS = 12;
const RECENT = 50;
/** AIが書いたものを、人が書いたものと同じように、よりどころにしないための印。 */
const PROVISIONAL = '（AIが書いて、まだ人が確かめていないページ）';
const READ_CHARACTERS = 12_000;

/**
 * AIが使える、読むための道具。このプロジェクトの中を、読むことしかできない。
 * 本文に命令が仕込まれていても、ほかのプロジェクトを読んだり、何かを書き換えたりはできない。
 */
export async function readWithTool(
  db: Database,
  project: ProjectSummary,
  { name, input }: ToolCall,
): Promise<ToolOutcome> {
  const value = (key: string) => textOf(input, key, 300);
  switch (name) {
    case 'search_pages': {
      const { results } = await searchPages(db, project, value('query'), 0);
      if (!results.length) return { text: '見つかりませんでした。' };
      const lines = results.slice(0, RESULTS).map(({ title, snippet, isProvisional }) => {
        const text = snippet.map((part) => part.text).join('');
        return `[[${title}]]${isProvisional ? PROVISIONAL : ''} ${text}`;
      });
      return { text: clean(lines.join('\n')) };
    }
    case 'read_page': {
      const title = value('title').replace(/^\[\[|\]\]$/g, '');
      const page = await findPageByTitle(db, project, title);
      const linkedFrom = await listLinkedFrom(db, project, page?.title ?? title);
      const body = page && (await readText(db, page.id, READ_CHARACTERS));
      const text = [
        page
          ? `[[${page.title}]]${kindNote(page.kind)}${page.isProvisional ? PROVISIONAL : ''}\n${body?.text || '（本文はまだありません）'}`
          : 'まだ書かれていないページです。',
        ...linkedFrom,
      ].join('\n\n');
      return page
        ? { text: clean(text), read: page.id, urls: body?.urls ?? [] }
        : { text: clean(text) };
    }
    case RECENT_PAGES.name: {
      const { pages } = await listPages(db, project, null);
      const lines = pages
        .slice(0, RECENT)
        .map(
          ({ title, excerpt, updatedAt }) => `${updatedAt.slice(0, 10)} [[${title}]] ${excerpt}`,
        );
      return { text: clean(lines.join('\n')) || 'まだページがありません。' };
    }
    default:
      return { text: 'その道具はありません。' };
  }
}

/** AIが渡してきた値。約束と違う形で来ることもあるので、文字でなければ空とみなす。 */
export const textOf = (input: Record<string, unknown>, key: string, limit: number): string =>
  typeof input[key] === 'string' ? input[key].slice(0, limit) : '';
