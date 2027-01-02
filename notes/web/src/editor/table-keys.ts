import {
  $caret,
  $cellPlace,
  $isTableCellNode,
  $lineBelow,
  $placeCaret,
} from '@brainoid/notes-document';
import { $getEditor, $getSelection, $isElementNode, $isRangeSelection } from 'lexical';

/** 表の中でだけ、いつもの動きから変えるキー。画面を見ないと決まらないものを、ここに置く。 */

/** 単語や行の単位で消す。セルの端で止め、隣のセルとつなげない。表の中でなければfalse。 */
export function $deleteInCell(isBackward: boolean, unit: 'word' | 'lineboundary'): boolean {
  const cell = $caret()?.line;
  const selection = $getSelection();
  if (!$isTableCellNode(cell) || !$isRangeSelection(selection)) return false;
  selection.modify('extend', isBackward, unit);
  if (!cell.isParentOf(selection.focus.getNode()) && !cell.is(selection.focus.getNode())) {
    selection.focus.set(cell.getKey(), isBackward ? 0 : cell.getChildrenSize(), 'element');
  }
  selection.removeText();
  return true;
}

/**
 * 上下のキーで、同じ列の上下のセルへ移る。ブラウザに任せると、隣のセルへ移ってしまう。
 * セルの中で折り返した行がまだあるときと、上に行がないときは、ブラウザに任せる。
 */
export function $moveInColumn(step: 1 | -1): boolean {
  const caret = $caret();
  const place = caret && $cellPlace();
  if (!place || !isAtEdge($getEditor().getElementByKey(place.cell.getKey()), step)) return false;
  const row = place.rows[place.index + step];
  if (row) {
    const cell = row.getCells()[Math.min(place.column, row.getChildrenSize() - 1)];
    if (cell) $placeCaret(cell, Math.min(caret.offset, cell.getTextContentSize()));
    return true;
  }
  const line = step === 1 ? $lineBelow(place.row) : place.row.getPreviousSibling();
  if (!$isElementNode(line)) return false;
  $placeCaret(line, step === 1 ? 0 : line.getTextContentSize());
  return true;
}

/** カーソルが、セルのいちばん上か下の行にあるか。 */
function isAtEdge(cell: HTMLElement | null, step: 1 | -1): boolean {
  const selection = cell?.ownerDocument.getSelection();
  const caret = selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null;
  // 空のセルでは、カーソルの場所がわからない。行は1つしかない。
  if (!cell || !caret?.height) return true;
  const { top, bottom } = cell.getBoundingClientRect();
  return (step === 1 ? bottom - caret.bottom : caret.top - top) < caret.height;
}
