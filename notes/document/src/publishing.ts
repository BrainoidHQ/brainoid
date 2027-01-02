import type { NoteFacts } from '@brainoid/notes-contract';
import { maskedLine } from './fact-lines.ts';
import { type Line, replaceText } from './lines.ts';
import { iconLink, mention, type ReferenceTarget, scanReferences } from './references.ts';

/** 一般公開したノートで、参加者の名前の代わりに見せる言葉。 */
export const HIDDEN_NAME = 'メンバー';
/** `[[/ほかのプロジェクト]]` の代わりに見せる言葉。 */
const HIDDEN_PROJECT = '別のプロジェクト';

export interface NoteText {
  lines: Line[];
  facts: NoteFacts;
}

/** メンションかアイコンになっている名前。人の名前とは限らない。 */
export function namesIn({ lines, facts }: NoteText): string[] {
  const texts = [...lines.map(maskedLine), ...facts.properties.flatMap(({ values }) => values)];
  return texts.flatMap((text) =>
    scanReferences(text).flatMap(({ target }) =>
      target.kind === 'mention' || target.kind === 'icon' ? [target.name] : [],
    ),
  );
}

/**
 * ログインしていない人に見せてよい形にする。メンションとアイコンの人の名前と、ほかのプロジェクトの名前を伏せる。
 * リンクでもメンションでもない、ただの文字として書いた名前は、そのまま残る。
 */
export function hideNames({ lines, facts }: NoteText, isPerson: (name: string) => boolean) {
  const findHidden = (text: string) =>
    scanReferences(text)
      .flatMap(({ start, end, target }) => {
        const shown = shownFor(target, isPerson);
        return shown === null ? [] : [{ start, end, shown }];
      })
      // 後ろから置き換えれば、前の場所はずれない。
      .toReversed();
  return {
    lines: lines.map((line) => ({
      ...line,
      spans: findHidden(maskedLine(line)).reduce(
        (spans, { shown, ...range }) => replaceText(spans, range, shown),
        line.spans,
      ),
    })),
    facts: {
      type: facts.type && (outsideTitle(facts.type) ?? facts.type),
      properties: facts.properties.map(({ name, values }) => ({
        name,
        values: values.map((value) =>
          findHidden(value).reduce(
            (next, { start, end, shown }) => next.slice(0, start) + shown + next.slice(end),
            value,
          ),
        ),
      })),
    },
  } satisfies NoteText;
}

/** 代わりに見せる文字。そのまま見せてよければnull。 */
function shownFor(target: ReferenceTarget, isPerson: (name: string) => boolean): string | null {
  switch (target.kind) {
    case 'mention':
      return isPerson(target.name) ? mention(HIDDEN_NAME) : null;
    case 'icon':
      return isPerson(target.name) ? iconLink(HIDDEN_NAME) : null;
    case 'note':
      return outsideTitle(target.title);
    default:
      return null;
  }
}

/** ほかのプロジェクトへのリンクなら、プロジェクトの名前を除いた文字。 */
function outsideTitle(title: string): string | null {
  const outside = title.match(/^\/[^/]*(?:\/(.+))?$/);
  return outside && (outside[1] ?? HIDDEN_PROJECT);
}
