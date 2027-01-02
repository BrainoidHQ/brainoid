import type { ProjectSummary } from '@brainoid/notes-contract';
import type { Database } from '@brainoid/shared-server';
import { findNoteByTitle, listNotes } from '../notes/notes.ts';
import { searchNotes } from '../notes/search.ts';
import { kindLabel, listLinkedFrom, readText } from './context.ts';
import type { ToolCall } from './model.ts';
import { clean, RECENT_NOTES } from './prompt.ts';

export interface ToolOutcome {
  text: string;
  /** 読んだノートのIDと、リンクになっているURL。 */
  read?: string;
  urls?: string[];
}

const RESULTS = 12;
const RECENT = 50;
/** AIが書いたものを、人が書いたものと同じように、よりどころにしないための印。 */
const PROVISIONAL = '（AIが書いて、まだ人が確かめていないノート）';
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
    case 'search_notes': {
      const { results } = await searchNotes(db, project, value('query'), 0);
      if (!results.length) return { text: '見つかりませんでした。' };
      const lines = results.slice(0, RESULTS).map(({ title, snippet, isProvisional }) => {
        const text = snippet.map((part) => part.text).join('');
        return `[[${title}]]${isProvisional ? PROVISIONAL : ''} ${text}`;
      });
      return { text: clean(lines.join('\n')) };
    }
    case 'read_note': {
      const title = value('title').replace(/^\[\[|\]\]$/g, '');
      const note = await findNoteByTitle(db, project, title);
      const linkedFrom = await listLinkedFrom(db, project, note?.title ?? title);
      const body = note && (await readText(db, note.id, READ_CHARACTERS));
      const text = [
        note
          ? `[[${note.title}]]${kindLabel(note.kind)}${note.isProvisional ? PROVISIONAL : ''}\n${body?.text || '（本文はまだありません）'}`
          : 'まだ書かれていないノートです。',
        ...linkedFrom,
      ].join('\n\n');
      return note
        ? { text: clean(text), read: note.id, urls: body?.urls ?? [] }
        : { text: clean(text) };
    }
    case RECENT_NOTES.name: {
      const { notes } = await listNotes(db, project, null);
      const lines = notes
        .slice(0, RECENT)
        .map(
          ({ title, excerpt, updatedAt }) => `${updatedAt.slice(0, 10)} [[${title}]] ${excerpt}`,
        );
      return { text: clean(lines.join('\n')) || 'まだノートがありません。' };
    }
    default:
      return { text: 'その道具はありません。' };
  }
}

/** AIが渡してきた値。約束と違う形で来ることもあるので、文字でなければ空とみなす。 */
export const textOf = (input: Record<string, unknown>, key: string, limit: number): string =>
  typeof input[key] === 'string' ? input[key].slice(0, limit) : '';
