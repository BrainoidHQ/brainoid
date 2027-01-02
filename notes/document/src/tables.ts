import {
  $createParagraphNode,
  $getSelection,
  $isElementNode,
  $isParagraphNode,
  $isRangeSelection,
  type ElementNode,
  type LexicalEditor,
  type LexicalNode,
  ParagraphNode,
} from 'lexical';
import { $createLineNode, type RowLine, type Span, TABLE_CELLS_MAX } from './lines.ts';
import {
  $createTableCellNode,
  $createTableRowNode,
  $isTableCellNode,
  $isTableRowNode,
  type Align,
  DividerLineNode,
  TableCellNode,
  TableRowNode,
} from './nodes.ts';
import {
  $caret,
  $deleteBetween,
  $getSelectedRange,
  $lines,
  $offsetOf,
  $placeCaret,
  $selectedLines,
  $textLines,
} from './positions.ts';
import { $syncReferences } from './reference-sync.ts';
import { $insertSpans } from './typing.ts';

/** 表の動き。画面に依存しないので、そのままテストできる。 */

const NEW_COLUMNS = 3;
const NEW_ROWS = 3;

// ---- 場所 ----

/** この行を含む表の、すべての行。続いた行が、1つの表になる。 */
export function $tableOf(row: TableRowNode): TableRowNode[] {
  const rows = [row];
  const extend = (next: LexicalNode | null, isBefore: boolean) => {
    for (let at = next; $isTableRowNode(at); ) {
      rows.splice(isBefore ? 0 : rows.length, 0, at);
      at = isBefore ? at.getPreviousSibling() : at.getNextSibling();
    }
  };
  extend(row.getPreviousSibling(), true);
  extend(row.getNextSibling(), false);
  return rows;
}

const $endOfTable = (row: TableRowNode): TableRowNode => $tableOf(row).at(-1) ?? row;

export interface CellPlace {
  cell: TableCellNode;
  row: TableRowNode;
  rows: TableRowNode[];
  /** 何番目の列か。 */
  column: number;
  /** 何番目の行か。0なら見出し。 */
  index: number;
}

export function $placeOfCell(cell: ElementNode | null | undefined): CellPlace | null {
  const row = cell?.getParent();
  if (!$isTableCellNode(cell) || !$isTableRowNode(row)) return null;
  const rows = $tableOf(row);
  return {
    cell,
    row,
    rows,
    column: row.getCells().findIndex((one) => one.is(cell)),
    index: rows.findIndex((one) => one.is(row)),
  };
}

/** カーソルか、選んだ範囲の始まりがある、表の場所。 */
export const $cellPlace = (): CellPlace | null => $placeOfCell($selectedLines()[0]);

const widthOf = (rows: readonly TableRowNode[]) =>
  Math.max(1, ...rows.map((row) => row.getCells().length));

/** 行の、文字の終わりにカーソルを置く。表の行なら、最後のセル。 */
export function $placeCaretAtEnd(line: ElementNode): void {
  const at = $isTableRowNode(line) ? line.getCells().at(-1) : line;
  if (at) $placeCaret(at, at.getTextContentSize());
}

// ---- 行を並べる ----

/** 下に入れる場所。表の途中には入れず、表の終わりにする。 */
export const $endOfLine = (line: ElementNode): ElementNode =>
  $isTableRowNode(line) ? $endOfTable(line) : line;

/** 別々の表が隣り合うと、1つにつながってしまう。間に空の行を入れる。 */
export function $keepApart(above: LexicalNode | null, below: LexicalNode | null): void {
  if (above && $isTableRowNode(above) && $isTableRowNode(below)) {
    above.insertAfter($createParagraphNode());
  }
}

/** 表の下に、続きを書くための行を用意する。 */
export function $lineBelow(row: TableRowNode): ElementNode {
  const last = $endOfTable(row);
  const next = last.getNextSibling();
  if ($isElementNode(next)) return next;
  const line = $createParagraphNode();
  last.insertAfter(line);
  return line;
}

// ---- 作る、消す ----

function $createRow(like: { aligns: readonly Align[]; depth: number }): TableRowNode {
  const row = $createTableRowNode();
  row.append(...like.aligns.map((align) => $createTableCellNode(align, like.depth)));
  return row;
}

const shapeOf = (row: TableRowNode) => ({
  aligns: row.getCells().map((cell) => cell.getAlign()),
  depth: row.getDepth(),
});

/** カーソルのある行に、空の表を入れる。行に文字があれば、その下に入れる。 */
export function $insertTable(): boolean {
  const caret = $caret();
  if (!caret || $isTableCellNode(caret.line)) return false;
  const { line } = caret;
  const aligns = Array.from({ length: NEW_COLUMNS }, () => 'none' as const);
  const rows = Array.from({ length: NEW_ROWS }, () =>
    $createRow({ aligns, depth: line.getIndent() }),
  );
  let last: ElementNode = line;
  for (const row of rows) {
    last.insertAfter(row);
    last = row;
  }
  const [first] = rows;
  if (!first) return false;
  if (!line.getTextContentSize() && $isParagraphNode(line)) line.remove();
  $keepApart(first.getPreviousSibling(), first);
  $keepApart(last, last.getNextSibling());
  $lineBelow(first);
  const [cell] = first.getCells();
  if (cell) $placeCaret(cell, 0);
  return true;
}

/** 打った「| 項目 | 値段 |」を、表の見出しにする。 */
export function $turnIntoTable(line: ElementNode, header: RowLine): void {
  const first = $createLineNode(header);
  line.replace(first);
  if (!$isTableRowNode(first)) return;
  const second = $createRow(shapeOf(first));
  first.insertAfter(second);
  $lineBelow(second);
  const [cell] = second.getCells();
  if (cell) $placeCaret(cell, 0);
}

export function $addRow(side: 'above' | 'below'): boolean {
  const place = $cellPlace();
  if (!place) return false;
  const row = $createRow(shapeOf(place.row));
  if (side === 'above') place.row.insertBefore(row);
  else place.row.insertAfter(row);
  const cell = row.getCells()[place.column];
  if (cell) $placeCaret(cell, 0);
  return true;
}

export function $removeRow(): boolean {
  const place = $cellPlace();
  if (!place) return false;
  const { rows, row, column, index } = place;
  const next = rows[index + 1] ?? rows[index - 1];
  if (!next) return $removeTable();
  $placeInRow(next, column);
  row.remove();
  return true;
}

export function $addColumn(side: 'left' | 'right'): boolean {
  const place = $cellPlace();
  if (!place) return false;
  const { rows, row, column } = place;
  const isSmall = isFillable(rows.length, widthOf(rows) + 1);
  for (const one of rows) {
    const cells = one.getCells();
    const beside = cells[column];
    const cell = $createTableCellNode('none', one.getDepth());
    // 大きすぎる表では、列の足りない行を、足りないままにする。
    if (!beside) isSmall && $fillRow(one, column + 1);
    else if (side === 'left') beside.insertBefore(cell);
    else beside.insertAfter(cell);
  }
  const added = row.getCells()[side === 'left' ? column : column + 1];
  if (added) $placeCaret(added, 0);
  return true;
}

export function $removeColumn(): boolean {
  const place = $cellPlace();
  if (!place) return false;
  const { rows, row, column } = place;
  if (widthOf(rows) === 1) return $removeTable();
  const beside = row.getCells()[column + 1] ?? row.getCells()[column - 1];
  if (beside) $placeCaret(beside, 0);
  for (const one of rows) {
    const cells = one.getCells();
    // 列が足りない行の、最後の1つを消すと、行ごとなくなってしまう。
    if (cells.length > 1) cells[column]?.remove();
    else if (column === 0) cells[0]?.clear();
  }
  return true;
}

/** 列の文字の寄せ方を変える。 */
export function $alignColumn(align: Align): boolean {
  const place = $cellPlace();
  if (!place) return false;
  for (const row of place.rows) row.getCells()[place.column]?.setAlign(align);
  return true;
}

/** 表を消す。元に戻しやすいように、あった場所に空の行を残す。 */
export function $removeTable(): boolean {
  const place = $cellPlace();
  if (!place) return false;
  const line = $createParagraphNode();
  place.rows[0]?.insertBefore(line);
  $placeCaret(line, 0);
  for (const row of place.rows) row.remove();
  return true;
}

/** すべての行を、この幅にそろえてよいか。1行だけが長い表では、空のセルが、際限なく増える。 */
const isFillable = (height: number, width: number) => height * width <= TABLE_CELLS_MAX;

/** 列が足りない行に、空のセルを足す。 */
function $fillRow(row: TableRowNode, width: number): void {
  const missing = width - row.getCells().length;
  for (let i = 0; i < missing; i++) row.append($createTableCellNode('none', row.getDepth()));
}

function $placeInRow(row: TableRowNode, column: number): void {
  const cells = row.getCells();
  const cell = cells[column] ?? cells.at(-1);
  if (cell) $placeCaret(cell, cell.getTextContentSize());
}

// ---- 打つ ----

const isEmptyRow = (row: TableRowNode) =>
  row.getCells().every((cell) => !cell.getTextContentSize());

/** 次か前のセルへ移る。最後のセルから進むと、行が増える。表の中でなければfalse。 */
export function $moveCell(step: 1 | -1): boolean {
  const place = $placeOfCell($caret()?.line) ?? $cellPlace();
  if (!place) return false;
  const cells = place.rows.flatMap((row) => row.getCells());
  const next = cells[cells.findIndex((cell) => cell.is(place.cell)) + step];
  if (next) $placeCaret(next, next.getTextContentSize());
  else if (step === 1) $appendRow(place.row);
  return true;
}

function $appendRow(from: TableRowNode): void {
  const last = $endOfTable(from);
  const row = $createRow(shapeOf(last));
  last.insertAfter(row);
  $placeInRow(row, 0);
}

/** 下の行の同じ列へ移る。最後の行なら、行を足す。空の行でもう一度押したら、表を終える。 */
export function $onCellEnter({ row, rows, column, index }: CellPlace): void {
  const next = rows[index + 1];
  if (next) {
    $placeInRow(next, column);
    return;
  }
  if (index === 0 || !isEmptyRow(row)) {
    $appendRow(row);
    return;
  }
  const below = row.getNextSibling();
  const line = $createParagraphNode();
  // すぐ下に空の行があれば、そこへ移る。
  const isFree = $isParagraphNode(below) && !below.getTextContentSize() && !below.getIndent();
  if (!isFree) row.insertAfter(line);
  $placeCaret(isFree ? below : line, 0);
  row.remove();
}

/** セルの先頭で消しても、隣のセルとはつなげない。空の行の先頭なら、その行を消す。 */
export function $onCellBackspace({ row, rows, column, index }: CellPlace): void {
  const before = rows[index - 1];
  if (column > 0 || !isEmptyRow(row)) return;
  if (!before && rows.length > 1) return;
  if (!before) {
    $removeTable();
    return;
  }
  $placeCaretAtEnd(before);
  row.remove();
}

// ---- 選んだ範囲を消す ----

/**
 * 選んだ文字を消す。表の中だけを選んだときは、文字だけを消して、表の形は残す。
 * 表の外から選んだときは、端から端まで選ばれた行だけを、行ごと消す。
 */
export function $removeSelection(): void {
  const selection = $getSelection();
  const range = $getSelectedRange();
  if (!range || !$isRangeSelection(selection)) return;
  const lines = $selectedLines();
  const [first, last] = [lines[0], lines.at(-1)];
  if (!first || !last || lines.length === 1 || !lines.some($isTableCellNode)) {
    selection.removeText();
    return;
  }
  const start = $offsetOf(range.from, first) ?? 0;
  const end = $offsetOf(range.to, last) ?? 0;
  const isAll =
    start === 0 && end === last.getTextContentSize() && lines.length === $textLines().length;
  const [from, to] = [$placeOfCell(first), $placeOfCell(last)];
  const isInOneTable = from && to?.rows.some((row) => row.is(from.row));

  // ふつうの行どうしの間に表があるなら、表を除いてから、いつものように前後の行をつなぐ。
  if (!from && !to) {
    for (const line of lines) if ($isTableCellNode(line)) line.getParent()?.remove();
    selection.removeText();
    return;
  }
  const isWhole = (line: ElementNode) =>
    (!line.is(first) || start === 0) && (!line.is(last) || end === line.getTextContentSize());
  const selected = new Set(lines.filter(isWhole).map((line) => line.getKey()));
  const rest: ElementNode[] = [];
  for (const line of lines) {
    const row = line.getParent();
    const isRowSelected =
      $isTableRowNode(row) && row.getCells().every((cell) => selected.has(cell.getKey()));
    const isRemoved = $isTableCellNode(line)
      ? isRowSelected && (isAll || !isInOneTable)
      : !line.is(first) && !line.is(last);
    if (isRemoved) continue;
    $deleteBetween(
      line,
      line.is(first) ? start : 0,
      line.is(last) ? end : line.getTextContentSize(),
    );
    $syncReferences(line);
    rest.push(line);
  }
  const kept = new Set(rest.flatMap((line) => [line.getKey(), line.getParent()?.getKey()]));
  const above = $blockAbove(first);
  const [caretLine] = rest;
  if (caretLine) $placeCaret(caretLine, caretLine.is(first) ? start : 0);
  else {
    const line = $createParagraphNode();
    if (above) above.insertAfter(line);
    else $lines()[0]?.insertBefore(line);
    $placeCaret(line, 0);
  }
  for (const line of lines) {
    const row = line.getParent();
    if (!$isTableRowNode(row)) {
      if (!kept.has(line.getKey())) line.remove();
    } else if (!kept.has(row.getKey())) row.remove();
  }
  for (const line of $lines()) if ($isTableRowNode(line)) $separateFrom(line, from, to);
}

/** この行のある、いちばん外側の行の、1つ上。 */
function $blockAbove(line: ElementNode): LexicalNode | null {
  const parent = line.getParent();
  return ($isTableRowNode(parent) ? parent : line).getPreviousSibling();
}

/** 間の行を消したために、別々だった表がつながったら、空の行で分ける。 */
function $separateFrom(row: TableRowNode, from: CellPlace | null, to: CellPlace | null): void {
  const next = row.getNextSibling();
  const isEndOf = (place: CellPlace | null, one: LexicalNode | null) =>
    !!place?.rows.some((candidate) => candidate.is(one));
  if (isEndOf(from, row) && isEndOf(to, next) && !isEndOf(to, row)) $keepApart(row, next);
}

/** 表のセルをまたいで選んでいるか。いつもの消し方では、セルどうしがつながってしまう。 */
export function $isAcrossCells(): boolean {
  const lines = $selectedLines();
  return lines.length > 1 && lines.some($isTableCellNode);
}

// ---- 貼り付け ----

/**
 * 表の中に、別の表を貼る。いまのセルを左上にして、文字を置き換える。足りない行と列は足す。
 * 表が大きくなりすぎるなら、何もせずfalseを返す。
 */
export function $fillCells(
  { rows, row, column, index }: CellPlace,
  grid: readonly Span[][][],
): boolean {
  const width = grid.reduce((most, cells) => Math.max(most, column + cells.length), widthOf(rows));
  if (!isFillable(Math.max(rows.length, index + grid.length), width)) return false;
  for (const one of rows) $fillRow(one, width);
  let target = row;
  let last: ElementNode | undefined;
  for (const [offset, cells] of grid.entries()) {
    const existing = rows[index + offset];
    if (existing) target = existing;
    else {
      const added = $createRow(shapeOf(target));
      target.insertAfter(added);
      target = added;
    }
    for (const [i, spans] of cells.entries()) {
      const cell = target.getCells()[column + i];
      if (!cell) continue;
      $deleteBetween(cell, 0, cell.getTextContentSize());
      $insertSpans(cell, 0, spans);
      $syncReferences(cell);
      last = cell;
    }
  }
  if (last) $placeCaretAtEnd(last);
  return true;
}

// ---- 形を守る ----

/**
 * 表と区切り線の形が崩れたら直す。いつもの編集では崩れないが、ブラウザや端末の入力の中には、
 * 行をつなげたり、行の外に文字を置いたりするものがある。書いた本人の編集に続けてだけ動く。
 */
export function registerTables(editor: LexicalEditor): () => void {
  const removers = [
    editor.registerNodeTransform(TableCellNode, (cell) => {
      if ($isTableRowNode(cell.getParent())) return;
      const line = $createParagraphNode();
      cell.replace(line, true);
      $syncReferences(line);
    }),
    editor.registerNodeTransform(TableRowNode, (row) => {
      for (const child of row.getChildren()) {
        if ($isTableCellNode(child)) continue;
        const cell = $createTableCellNode('none', row.getDepth());
        child.replace(cell);
        cell.append(...($isElementNode(child) ? child.getChildren() : [child]));
      }
      if (!row.getChildrenSize()) row.remove();
    }),
    editor.registerNodeTransform(DividerLineNode, (divider) => {
      if (divider.getTextContentSize()) $replaceDivider(divider);
    }),
    editor.registerNodeTransform(ParagraphNode, (line) => {
      if (!$isTableCellNode(line.getParent())) return;
      for (const child of line.getChildren()) line.insertBefore(child);
      line.remove();
    }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}

/** 区切り線を消す。線に変えるのと同時に、ほかの人が書いた文字が中にあれば、ふつうの行として残す。 */
export function $removeDivider(divider: DividerLineNode): void {
  if (divider.getTextContentSize()) $replaceDivider(divider);
  else divider.remove();
}

function $replaceDivider(divider: DividerLineNode): void {
  const line = $createParagraphNode();
  divider.replace(line, true);
  $syncReferences(line);
}
