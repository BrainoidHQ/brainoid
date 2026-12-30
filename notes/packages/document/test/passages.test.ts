import {
  $getRoot,
  $getSelection,
  $isRangeSelection,
  createEditor,
  type LexicalEditor,
} from 'lexical';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  $createLineNode,
  $insertBelowPassage,
  $isPassageUnchanged,
  $isReferenceNode,
  $lines,
  $readLines,
  $replacePassage,
  $selectedPassage,
  $textLines,
  documentNodes,
  formatMarkdown,
  type Passage,
  parseMarkdown,
  registerReferences,
} from '../src/index.ts';
import { $deleteBetween, $placeCaret, $setPoint } from '../src/positions.ts';
import { $insertSpans } from '../src/typing.ts';
import { $type, connect, settle, syncAll } from './client.ts';

let editor: LexicalEditor;

const run = <T>(change: () => T): T => {
  let result: T | undefined;
  const apply = () => {
    result = change();
  };
  editor.update(apply, { discrete: true });
  return result as T;
};

const open = (markdown: string) =>
  run(() => {
    $getRoot()
      .clear()
      .append(...parseMarkdown(markdown).map($createLineNode));
  });

type Place = [line: number, offset: number];

function $select([fromLine, from]: Place, [toLine, to]: Place): void {
  const first = $lines()[fromLine];
  const last = $lines()[toLine];
  if (!first || !last) throw new Error('行がありません');
  $placeCaret(first, from);
  const selection = $getSelection();
  if ($isRangeSelection(selection)) $setPoint(selection.focus, last, to);
}

const select = (from: Place, to: Place): Passage => {
  const passage = run(() => {
    $select(from, to);
    return $selectedPassage();
  });
  if (!passage) throw new Error('何も選ばれていません');
  return passage;
};

const replace = (passage: Passage, text: string) => run(() => $replacePassage(passage, text));
const insertBelow = (passage: Passage, text: string) =>
  run(() => $insertBelowPassage(passage, text));

const markdown = () => editor.getEditorState().read(() => formatMarkdown($readLines()));

beforeEach(() => {
  editor = createEditor({
    nodes: [...documentNodes],
    onError: (error) => {
      throw error;
    },
  });
  registerReferences(editor);
});

describe('選んだところを読む', () => {
  it('1行の途中だけを選ぶと、そこだけを読む', () => {
    open('昔は**とても**良い本です');
    expect(select([0, 2], [0, 5])).toMatchObject({
      markdown: '**とても**',
      part: { start: 2, end: 5 },
    });
  });

  it('後ろから選んでも同じ', () => {
    open('とても良い本です');
    expect(select([0, 5], [0, 3])).toMatchObject({ markdown: '良い', part: { start: 3, end: 5 } });
  });

  it('1行をすべて選んだときは、見出しの記号を付けずに読む', () => {
    open('## 良い本');
    expect(select([0, 0], [0, 3])).toMatchObject({ markdown: '良い本', part: null });
  });

  it('何行かにまたがるときは、途中から選んでも、行の全体を読む', () => {
    open('# 本\n- 良い本\n- 悪い本\n終わり');
    const passage = select([1, 1], [2, 2]);
    expect(passage).toMatchObject({ markdown: '- 良い本\n- 悪い本', part: null });
    expect(passage.lines).toHaveLength(2);
  });

  it('次の行の頭で選び終えたら、その行は入れない', () => {
    open('1行目\n2行目\n3行目');
    expect(select([0, 0], [2, 0]).markdown).toBe('1行目\n2行目');
  });

  it('深い箇条書きだけを選んでも、浅い段から読む', () => {
    open('- 親\n  - 子\n    - 孫\n  - 子2');
    expect(select([1, 0], [3, 2]).markdown).toBe('- 子\n  - 孫\n- 子2');
  });

  it('カーソルだけのときや、空白だけのときは、読まない', () => {
    open('本\n\n　 \n');
    expect(() => select([0, 1], [0, 1])).toThrow('何も選ばれていません');
    expect(() => select([1, 0], [3, 0])).toThrow('何も選ばれていません');
  });
});

describe('置き換える', () => {
  it('選んだところだけを直し、まわりの文字と書式は変えない', () => {
    open('**昔は**とても良い本です。[[宮沢賢治]]');
    expect(replace(select([0, 2], [0, 7]), 'すばらしい')).toBe(true);
    expect(markdown()).toBe('**昔は**すばらしい本です。[[宮沢賢治]]');
  });

  it('直した文章の中のリンクは、リンクになる', () => {
    open('宮沢賢治の本');
    replace(select([0, 0], [0, 4]), '[[宮沢賢治]]');
    expect(run(() => $lines()[0]?.getChildren().filter($isReferenceNode).length)).toBe(1);
  });

  it('1行の途中を何行かに直した案は、1行につなげて入れる', () => {
    open('昔はとても良い本です');
    replace(select([0, 2], [0, 5]), 'とても\n- すごく');
    expect(markdown()).toBe('昔はとても すごく良い本です');
  });

  it('見出しを直しても、見出しのまま', () => {
    open('## とても良い本\n本文');
    replace(select([0, 0], [0, 6]), '良い本');
    expect(markdown()).toBe('## 良い本\n本文');
  });

  it('引用を何行かに直しても、引用のまま', () => {
    open('> 1つ目。2つ目。\n本文');
    replace(select([0, 0], [0, 8]), '1つ目。\n2つ目。');
    expect(markdown()).toBe('> 1つ目。\n> 2つ目。\n本文');
  });

  it('行が減っても増えても、前後の行は変えない', () => {
    open('前\n1\n2\n3\n後');
    replace(select([1, 0], [3, 1]), 'まとめ');
    expect(markdown()).toBe('前\nまとめ\n後');
    replace(select([1, 0], [1, 3]), '- a\n- b\n- c');
    expect(markdown()).toBe('前\n- a\n- b\n- c\n後');
  });

  it('深い箇条書きは、もとの深さに戻す', () => {
    open('- 親\n  - 子1\n  - 子2\n- 次');
    replace(select([1, 0], [2, 2]), '- こども1\n  - 孫\n- こども2');
    expect(markdown()).toBe('- 親\n  - こども1\n    - 孫\n  - こども2\n- 次');
  });

  it('変わらない行は、作り直さない', () => {
    open('1行目\n2行目\n3行目');
    const passage = select([0, 0], [2, 3]);
    replace(passage, '1行目\n二行目\n3行目');
    expect(run(() => $lines().map((line) => line.getKey()))).toEqual(
      passage.lines.map(({ key }) => key),
    );
    expect(markdown()).toBe('1行目\n二行目\n3行目');
  });

  it('絵文字の途中で分けない', () => {
    open('😀です');
    replace(select([0, 0], [0, 4]), '😁です');
    expect(markdown()).toBe('😁です');
  });

  it('待っている間に変わっていたら、何もしない', () => {
    open('1行目\n2行目\n3行目');
    const passage = select([0, 0], [1, 3]);
    expect(run(() => $isPassageUnchanged(passage))).toBe(true);
    run(() => $type(1, 3, '！'));
    expect(run(() => $isPassageUnchanged(passage))).toBe(false);
    expect(replace(passage, 'まとめ')).toBe(false);
    expect(markdown()).toBe('1行目\n2行目！\n3行目');
  });

  it('間に行が増えても、行が消えても、何もしない', () => {
    open('1行目\n2行目');
    const passage = select([0, 0], [1, 3]);
    run(() => $lines()[0]?.insertAfter($createLineNode(parseMarkdown('間')[0] as never)));
    expect(replace(passage, 'まとめ')).toBe(false);
    run(() => $lines()[1]?.remove());
    expect(run(() => $isPassageUnchanged(passage))).toBe(true);
    run(() => $lines()[1]?.remove());
    expect(replace(passage, 'まとめ')).toBe(false);
  });

  it('空の案では、何もしない', () => {
    open('1行目');
    expect(replace(select([0, 0], [0, 3]), ' \n')).toBe(false);
    expect(markdown()).toBe('1行目');
  });
});

describe('表の書き直し', () => {
  const TABLE = '| 名前 | 値段 |\n| --- | ---: |\n| りんご | 100 |\n| みかん | 80 |';

  /** 選ぶ場所は、セルも1行と数える。 */
  const selectCells = ([fromLine, from]: Place, [toLine, to]: Place): Passage => {
    const passage = run(() => {
      const [first, last] = [$textLines()[fromLine], $textLines()[toLine]];
      if (!first || !last) throw new Error('行がありません');
      $placeCaret(first, from);
      const selection = $getSelection();
      if ($isRangeSelection(selection)) $setPoint(selection.focus, last, to);
      return $selectedPassage();
    });
    if (!passage) throw new Error('何も選ばれていません');
    return passage;
  };

  it('セルの中だけなら、文字を直す', () => {
    open(TABLE);
    const passage = selectCells([2, 0], [2, 3]);
    expect(passage.markdown).toBe('りんご');
    expect(replace(passage, '青りんご')).toBe(true);
    expect(markdown()).toBe(TABLE.replace('りんご', '青りんご'));
  });

  it('表の全体を直しても、変わらないセルは作り直さない', () => {
    open(`前\n\n${TABLE}\n\n後`);
    const keys = run(() => $textLines().map((line) => line.getKey()));
    const passage = selectCells([1, 0], [6, 2]);
    expect(passage.markdown).toBe(TABLE);
    const next = TABLE.replace('100', '120円').replace('値段', '価格');
    expect(replace(passage, next)).toBe(true);
    expect(markdown()).toBe(`前\n\n${next}\n\n後`);
    expect(run(() => $textLines().map((line) => line.getKey()))).toEqual(keys);
  });

  it('行や列が増えても減っても、表の形が揃う', () => {
    open(TABLE);
    const next = '| 名前 | 値段 | 数 |\n| --- | ---: | --- |\n| りんご | 100 | 1 |';
    expect(replace(selectCells([0, 0], [5, 2]), next)).toBe(true);
    expect(markdown()).toBe(next);
  });

  it('文章を表に、表を文章に直せる', () => {
    open('りんごは100円\nみかんは80円');
    expect(replace(selectCells([0, 0], [1, 6]), TABLE)).toBe(true);
    expect(markdown()).toBe(TABLE);
    expect(replace(selectCells([0, 0], [5, 2]), 'りんごは100円\nみかんは80円')).toBe(true);
    expect(markdown()).toBe('りんごは100円\nみかんは80円');
  });

  it('セルを選んで下に入れると、表の下に入る', () => {
    open(`${TABLE}\n\n後`);
    expect(insertBelow(selectCells([2, 0], [2, 3]), '- 説明')).toBe(true);
    expect(markdown()).toBe(`${TABLE}\n\n- 説明\n後`);
  });

  it('番号付きリストを直しても、番号は続く', () => {
    open('1. 一\n2. 二\n3. 三');
    expect(replace(selectCells([1, 0], [1, 1]), 'に')).toBe(true);
    expect(markdown()).toBe('1. 一\n2. に\n3. 三');
  });
});

describe('下に入れる', () => {
  it('もとの文章を残して、すぐ下に入れる', () => {
    open('良い本です。\n次の行');
    expect(insertBelow(select([0, 0], [0, 2]), 'A good book.')).toBe(true);
    expect(markdown()).toBe('良い本です。\nA good book.\n次の行');
  });

  it('待っている間に変わっていても入る。選んだ行がすべて消えたら入らない', () => {
    open('1行目\n2行目\n3行目');
    const passage = select([0, 0], [1, 3]);
    run(() => $lines()[1]?.remove());
    expect(insertBelow(passage, 'まとめ')).toBe(true);
    expect(markdown()).toBe('1行目\nまとめ\n3行目');
    run(() => $lines()[0]?.remove());
    expect(insertBelow(passage, 'まとめ')).toBe(false);
  });
});

describe('ほかの人が同時に書いているとき', () => {
  const $selectAll = (count: number) => {
    $select([0, 0], [count - 1, $lines()[count - 1]?.getTextContentSize() ?? 0]);
    return $selectedPassage() as Passage;
  };

  it('置き換えた行に同時に書いた文字も、残る', async () => {
    const [mine, other] = await connect(2, ['とても良い本です', '次の行']);
    if (!mine || !other) throw new Error('足りません');
    other.edit(() => $type(0, 8, '（初版）'));
    mine.edit(() => $replacePassage($selectAll(1), 'すごく良い本です'));
    await syncAll([mine, other]);
    await settle();
    expect(mine.markdown()).toEqual(['すごく良い本です（初版）', '次の行']);
    expect(other.snapshot()).toBe(mine.snapshot());
    expect([...mine.errors, ...other.errors]).toEqual([]);
  });

  it('1行の途中を置き換えても、同じ行の別のところは残る', async () => {
    const [mine, other] = await connect(2, ['とても良い本です']);
    if (!mine || !other) throw new Error('足りません');
    other.edit(() => {
      const line = $lines()[0];
      if (!line) return;
      $deleteBetween(line, 6, 8);
      $insertSpans(line, 6, [{ text: 'だ', formats: [] }]);
    });
    mine.edit(() => {
      $select([0, 0], [0, 3]);
      $replacePassage($selectedPassage() as Passage, 'すごく');
    });
    await syncAll([mine, other]);
    expect(mine.markdown()).toEqual(['すごく良い本だ']);
    expect(other.snapshot()).toBe(mine.snapshot());
  });
});
