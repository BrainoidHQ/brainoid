import { noteKey } from '@brainoid/notes-contract';
import { maskedLine } from './fact-lines.ts';
import { type Line, lineText, replaceText } from './lines.ts';
import { formatMarkdown, parseMarkdown } from './markdown.ts';
import { type Reference, scanReferences } from './references.ts';

/**
 * AIが直した文章を、人に見せる変更案の形にする。
 *
 * 選んだ人の文章として本文に入るので、もとの文章か、頼みの中になかったものは、文字だけにする。
 * - リンクと画像：開くだけで、ノートの中身をURLに載せて送らされるおそれがある
 * - メンションとアイコン：書いていない頼みや、ほかの人の発言に見えてしまう
 * プロジェクトの中のノートへのリンクは、外につながらないので、新しく増えてもよい。
 */
export function tidyRewrite(result: string, source: string, request = ''): string {
  const known = new Set(
    [source, request].flatMap((text) =>
      parseMarkdown(text).flatMap((line) => scanReferences(maskedLine(line)).map(keyOf)),
    ),
  );
  const isNew = (reference: Reference) => !isInside(reference) && !known.has(keyOf(reference));
  const lines = withoutBlankEnds(parseMarkdown(result).map((line) => plainly(line, isNew)));
  return lines.length ? formatMarkdown(lines) : '';
}

/** 当てはまる参照を、文字だけにした行。 */
export function plainly(line: Line, isUnwanted: (reference: Reference) => boolean): Line {
  let { spans } = line;
  for (;;) {
    const text = maskedLine({ ...line, spans });
    const found = scanReferences(text).find(isUnwanted);
    if (!found) return { ...line, spans };
    spans = replaceText(spans, found, labelOf(found, text));
  }
}

/** 前と後ろの空行を除いた行。 */
export function withoutBlankEnds(lines: readonly Line[]): Line[] {
  const from = lines.findIndex((line) => lineText(line).trim());
  const to = lines.findLastIndex((line) => lineText(line).trim());
  return from === -1 ? [] : lines.slice(from, to + 1);
}

const isInside = ({ target }: Reference) =>
  target.kind === 'note' && !target.isMention && !target.title.startsWith('/');

function keyOf({ target }: Reference): string {
  switch (target.kind) {
    case 'note':
      return `${target.isMention ? '@' : ''}[[${noteKey(target.title)}`;
    case 'mention':
      return `@${noteKey(target.name)}`;
    case 'icon':
      return `icon:${noteKey(target.name)}`;
    case 'url':
      return target.url;
    case 'image':
      return `!${target.url}`;
  }
}

/** 記号を外して、読む人に見えていた文字だけを残す。 */
function labelOf({ target, start, end, parts }: Reference, text: string): string {
  switch (target.kind) {
    case 'note':
      return target.title.replace(/^\/+/, '');
    case 'mention':
      return target.name;
    case 'icon':
      return '';
    case 'image':
      return target.alt;
    case 'url':
      // 文字が付いていないURLは、押せない形にして残す。
      return parts.length === 1
        ? text.slice(start, end).replace(/^https?:\/\//, '')
        : text.slice(parts[1]?.start, parts[1]?.end);
  }
}
