import { formatMarkdown, rowLine } from '@brainoid/notes-document';

/**
 * 表計算の画面などから写した、表だけのHTMLを、Markdownの表にする。
 * 文章に混ざった表は、文字として貼るほうが自然なので、ここでは扱わない。
 */
export function readPastedTable(data: DataTransfer): string | null {
  const html = data.getData('text/html');
  if (!/<table[\s>]/i.test(html)) return null;
  // DOMParserで読むだけなら、中の画像もスクリプトも動かない。
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  const [table, ...others] = body.querySelectorAll('table');
  if (!table || others.length) return null;
  const rows = [...table.rows].map((row) => [...row.cells].map(textOf));
  table.remove();
  for (const hidden of body.querySelectorAll('style, script')) hidden.remove();
  if (body.textContent?.trim() || !rows.some((cells) => cells.length > 0)) return null;
  // 1つのセルだけなら、文字として貼る。
  if (rows.length === 1 && rows[0]?.length === 1) return null;
  return formatMarkdown(
    rows.map((cells) => rowLine(cells.map((text) => (text ? [{ text, formats: [] }] : [])))),
  );
}

const textOf = (cell: HTMLTableCellElement) => (cell.textContent ?? '').replace(/\s+/g, ' ').trim();
