import { noteKey } from '@brainoid/notes-contract';
import { closingFence, codeReader, FENCE, splitIndent } from './markdown.ts';
import { fileIdOf, fileUrl, matchReference, noteLink } from './references.ts';
import { trimEndOf } from './trim.ts';

/**
 * 書き出したファイルの名前と、ファイルどうしのリンク。
 *
 * ほかの道具は `[[タイトル]]` をリンクと読まないので、書き出すときは `[タイトル](タイトル.md)` にする。
 * タイトルに使えてもファイル名には使えない文字があるので、行き先は、いつもファイル名で書く。
 */

/** OKFが、一覧と変更の記録に使うと決めている名前。ノートには使えない。 */
const RESERVED = ['index', 'log'];

/** どのOSでも使えるファイル名。違うタイトルが同じ名前になることはある。 */
export function noteFileName(title: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ファイル名に使えない文字を除くため
  const safe = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\./, '_');
  const trimmed = trimEndOf(safe, '. ');
  const base = trimmed === safe ? safe : `${trimmed}_`;
  const short = [...base].slice(0, 80).join('');
  return `${short}${RESERVED.includes(short.toLowerCase()) ? '_' : ''}.md`;
}

/** タイトルから、リンクに見せる名前と、行き先のファイルを決める。 */
export type FindFile = (title: string) => { title: string; file: string };

export const fileLink = ({ title, file }: ReturnType<FindFile>) =>
  `[${title.replace(/[\\`*_<|~]|&(?=#?\w+;)/g, '\\$&')}](${encodePath(file)})`;

/** 日本語は、人もAIもファイル名とすぐに見比べられるように、%に替えない。 */
const encodePath = (file: string) =>
  file.replace(
    /[ %#&(){}^`]/g,
    (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
  );

/** ノートへのリンクを、ファイルへのリンクにする。ほかのプロジェクトのノートは、文字のまま残す。 */
export function linkFiles(markdown: string, find: FindFile): string {
  const link: Rewrite = (row, index, isCell) => {
    // 「!」に続くリンクは、画像と読まれないようにする。
    if (row[index] === '!') {
      const next = row[index + 1] === '[' ? link(row, index + 1, isCell) : null;
      return next && { ...next, text: `\\!${next.text}` };
    }
    const reference = matchReference(row, index);
    if (reference?.target.kind !== 'note' || reference.target.title.startsWith('/')) return null;
    const mark = reference.target.isMention ? row.slice(index, index + 1) : '';
    const inCell = (text: string) => (isCell ? text.replaceAll('\\|', '|') : text);
    const title = inCell(reference.target.title);
    // 書いたままの空白を残し、取り込み直したときに、同じ文字に戻るようにする。
    const written = inCell(row.slice(index + mark.length + 2, reference.end - 2));
    const found = find(title);
    const shown = noteKey(found.title) === noteKey(title) ? written : found.title;
    return { end: reference.end, text: mark + fileLink({ ...found, title: shown }) };
  };
  return rewriteLinks(markdown, link);
}

const FILE_LINK = /\[((?:\\.|[^\\[\]\n])+)\]\(([^()\s]+)\)/y;

/** linkFilesの逆。見せる名前と行き先が合わないリンクは、人が書いたものなので、そのまま残す。 */
export const unlinkFiles = (markdown: string): string =>
  rewriteLinks(markdown, (row, index, isCell) => {
    FILE_LINK.lastIndex = index;
    const [whole, shown, path] = FILE_LINK.exec(row) ?? [];
    if (whole === undefined || shown === undefined || path === undefined) return null;
    const title = shown.replace(/\\([!-/:-@[-`{-~])/g, '$1');
    if (!isFileOf(path, title)) return null;
    const text = noteLink(isCell ? title.replaceAll('|', '\\|') : title);
    return { end: index + whole.length, text };
  });

/** 入れた画像への行き先を、一緒に書き出したファイルの場所にする。findがnullを返したものは、そのまま残す。 */
export const linkStored = (markdown: string, find: (id: string) => string | null): string =>
  rewriteLinks(markdown, (row, index) => {
    const reference = matchReference(row, index);
    const target = reference?.target;
    if (target?.kind !== 'url' && target?.kind !== 'image') return null;
    const path = find(fileIdOf(target.url) ?? '');
    if (!reference || path === null) return null;
    const before = row.slice(index, reference.end - target.url.length - 1);
    return { end: reference.end, text: `${before}${encodePath(path)})` };
  });

const LOCAL_LINK =
  /(!?)\[((?:\\.|[^\\[\]\n])*)\]\((?:<([^<>\n]+)>|((?:[^()\s<>]|\([^()\s<>]*\))+))(?:\s+"[^"\n]*")?\)/y;

/** linkStoredの逆。ほかの道具が書いた `![図](../images/図.png)` も読む。findは、ファイルの場所から番号を決める。 */
export const unlinkStored = (markdown: string, find: (path: string) => string | null): string =>
  rewriteLinks(markdown, (row, index, isCell) => {
    LOCAL_LINK.lastIndex = index;
    const [whole, mark = '', shown = '', quoted, plain] = LOCAL_LINK.exec(row) ?? [];
    const path = quoted ?? plain;
    if (whole === undefined || path === undefined || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(path)) {
      return null;
    }
    const id = find(decodePath(path));
    if (id === null) return null;
    const label = shown.replace(/\\([!-/:-@[-`{-~])/g, '$1').replace(/[[\]]/g, '');
    const text = `${mark}[${label || (mark ? '' : path)}](${fileUrl(id)})`;
    return { end: index + whole.length, text: isCell ? text.replaceAll('|', '\\|') : text };
  });

function isFileOf(path: string, title: string): boolean {
  const file = decodePath(path);
  const own = noteKey(noteFileName(title.replace(/\s+/gu, ' ').trim()));
  return own === noteKey(file) || own === noteKey(file.replace(/ \(\d+\)\.md$/, '.md'));
}

function decodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** 表の中なら、isCellがtrue。セルの中では、リンクの中でも「|」を「\|」と書く。 */
type Rewrite = (
  row: string,
  index: number,
  isCell: boolean,
) => { end: number; text: string } | null;

/** 表の見出しの下にある、「| --- | --- |」の行。 */
const TABLE_RULE = /^\|(?:\s*:?-+:?\s*\|)+\s*$/;

/** コードと、\で打ち消した記号を飛ばしながら、リンクを書き換える。 */
function rewriteLinks(markdown: string, rewrite: Rewrite): string {
  let close: RegExp | null = null;
  let isTable = false;
  const rows = markdown.split('\n');
  return rows
    .map((row, index) => {
      if (close) {
        if (close.test(row)) close = null;
        return row;
      }
      const { text } = splitIndent(row);
      const [, mark] = text.match(FENCE) ?? [];
      if (mark) {
        close = closingFence(mark);
        return row;
      }
      isTable =
        text.startsWith('|') &&
        (isTable || TABLE_RULE.test(splitIndent(rows[index + 1] ?? '').text));
      return rewriteRow(row, rewrite, isTable);
    })
    .join('\n');
}

function rewriteRow(row: string, rewrite: Rewrite, isCell: boolean): string {
  const readCode = codeReader(row);
  let output = '';
  for (let i = 0; i < row.length; ) {
    const char = row[i] as string;
    const link = /[![@＠]/.test(char) ? rewrite(row, i, isCell) : null;
    const code = char === '`' ? readCode(i) : null;
    const end = link?.end ?? code?.end ?? i + (char === '\\' ? 2 : 1);
    output += link?.text ?? row.slice(i, end);
    i = end;
  }
  return output;
}
