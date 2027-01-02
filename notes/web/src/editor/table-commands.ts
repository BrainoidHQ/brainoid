import {
  $addColumn,
  $addRow,
  $alignColumn,
  $removeColumn,
  $removeRow,
  $removeTable,
} from '@brainoid/notes-document';

export interface TableCommand {
  name: string;
  /** 「/」のメニューで、名前のほかに見つかる言葉。 */
  words: readonly string[];
  isDanger?: boolean;
  $run: () => void;
}

/** 表の形を変える操作。カーソルのあるセルを基準にする。 */
export const TABLE_COMMANDS: readonly TableCommand[] = [
  { name: '下に行を追加', words: ['ぎょう', 'gyou', 'した', 'row'], $run: () => $addRow('below') },
  { name: '上に行を追加', words: ['ぎょう', 'gyou', 'うえ', 'row'], $run: () => $addRow('above') },
  {
    name: '右に列を追加',
    words: ['れつ', 'retu', 'retsu', 'みぎ', 'column'],
    $run: () => $addColumn('right'),
  },
  {
    name: '左に列を追加',
    words: ['れつ', 'retu', 'retsu', 'ひだり', 'column'],
    $run: () => $addColumn('left'),
  },
  {
    name: '列を左揃えにする',
    words: ['よせ', 'yose', 'ひだり', 'left'],
    $run: () => $alignColumn('left'),
  },
  {
    name: '列を中央揃えにする',
    words: ['よせ', 'yose', 'ちゅうおう', 'center'],
    $run: () => $alignColumn('center'),
  },
  {
    name: '列を右揃えにする',
    words: ['よせ', 'yose', 'みぎ', 'right'],
    $run: () => $alignColumn('right'),
  },
  {
    name: '行を削除',
    words: ['けす', 'kesu', 'さくじょ', 'delete'],
    isDanger: true,
    $run: $removeRow,
  },
  {
    name: '列を削除',
    words: ['けす', 'kesu', 'さくじょ', 'delete'],
    isDanger: true,
    $run: $removeColumn,
  },
  {
    name: '表を削除',
    words: ['けす', 'kesu', 'さくじょ', 'delete'],
    isDanger: true,
    $run: $removeTable,
  },
];
