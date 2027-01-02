import {
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  createEditor,
  type LexicalEditor,
} from 'lexical';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  $addColumn,
  $addRow,
  $alignColumn,
  $canStyleLines,
  $caret,
  $convertTypedSpace,
  $copyAsMarkdown,
  $createLineNode,
  $insertDivider,
  $insertMarkdown,
  $insertTable,
  $isAcrossCells,
  $lines,
  $moveLines,
  $onBackspace,
  $onDelete,
  $onEnter,
  $onSpace,
  $onTab,
  $readFactLine,
  $readLines,
  $removeColumn,
  $removeRow,
  $removeSelection,
  $removeTable,
  $selectedLineStyle,
  $setLineStyle,
  $textLines,
  $toggleLineStyle,
  documentNodes,
  formatMarkdown,
  type Line,
  parseMarkdown,
  registerReferences,
  registerTables,
} from '../src/index.ts';
import { $placeCaret, $setPoint } from '../src/positions.ts';

/** カーソルの位置。2つあれば、その間を選ぶ。 */
const CARET = '‸';

let editor: LexicalEditor;
const run = <T>(change: () => T): T => {
  let result: T | undefined;
  const apply = () => {
    result = change();
  };
  editor.update(apply, { discrete: true });
  return result as T;
};

function open(...markdown: string[]): void {
  run(() => {
    const lines = parseMarkdown(markdown.join('\n')).map($createLineNode);
    $getRoot()
      .clear()
      .append(...lines);
  });
  const places = run(() => {
    const found: { index: number; offset: number }[] = [];
    for (const [index, line] of $textLines().entries()) {
      for (const text of line.getAllTextNodes()) {
        for (let at = text.getTextContent().indexOf(CARET); at !== -1; ) {
          const before = text
            .getPreviousSiblings()
            .reduce((size, node) => size + node.getTextContentSize(), 0);
          found.push({ index, offset: before + at });
          text.spliceText(at, 1, '');
          at = text.getTextContent().indexOf(CARET);
        }
      }
    }
    return found;
  });
  run(() => {
    const [from, to = from] = places;
    const lines = $textLines();
    const [first, last] = [lines[from?.index ?? 0], lines[to?.index ?? 0]];
    if (!from || !to || !first || !last) return;
    $placeCaret(first, from.offset);
    const selection = $getSelection();
    if (places.length > 1 && $isRangeSelection(selection))
      $setPoint(selection.focus, last, to.offset);
  });
}

const type = (text: string) =>
  run(() => {
    const selection = $getSelection();
    if ($isRangeSelection(selection)) selection.insertText(text);
  });

/** いまの本文。カーソルの場所も書く。 */
const now = () => {
  run(() => {
    const caret = $caret();
    if (!caret) return;
    $placeCaret(caret.line, caret.offset);
    const selection = $getSelection();
    if ($isRangeSelection(selection)) selection.insertText(CARET);
  });
  const text = editor.getEditorState().read(() => formatMarkdown($readLines()));
  return text.split('\n');
};

beforeEach(() => {
  editor = createEditor({
    nodes: [...documentNodes],
    onError: (error) => {
      throw error;
    },
  });
  registerReferences(editor);
  registerTables(editor);
});

const TABLE = ['| 名前 | 値段 |', '| --- | --- |', '| りんご | 100 |', '| みかん | 80 |'];

describe('表を作る', () => {
  it('「| 項目 | 値段 |」とEnterで、見出しと次の行ができる', () => {
    open(`| 項目 | **値段** |${CARET}`);
    expect(run($onEnter)).toBe(true);
    expect(now()).toEqual(['| 項目 | **値段** |', '| --- | --- |', `| ${CARET} | |`, '', '']);
  });

  it('列が1つだけのものや、線の行は、表にしない', () => {
    for (const text of ['| 項目 |', '\\| --- | --- |', '| | |', '项 | 目']) {
      open(text + CARET);
      run($onEnter);
      expect(now()).toEqual([text, CARET]);
    }
  });

  it('空の行に入れると、その場所にできる。文字のある行なら、その下にできる', () => {
    open(`${CARET}`, '下');
    run($insertTable);
    const made = [`| ${CARET} | | |`, '| --- | --- | --- |', '| | | |', '| | | |'];
    expect(now()).toEqual([...made, '', '下']);
    open(`上${CARET}`);
    run($insertTable);
    expect(now()).toEqual(['上', '', ...made, '', '']);
  });

  it('表のすぐ下に入れても、前の表とつながらない', () => {
    open(...TABLE, '', `${CARET}`);
    run($insertTable);
    expect(run(() => $lines().map((line) => line.getType()))).toEqual([
      'table-row',
      'table-row',
      'table-row',
      'paragraph',
      'table-row',
      'table-row',
      'table-row',
      'paragraph',
    ]);
  });

  it('箇条書きの中では、同じ深さの表になる', () => {
    open('- 上', `- ${CARET}`);
    run($insertTable);
    expect(now().slice(0, 4)).toEqual(['- 上', '', `  | ${CARET} | | |`, '  | --- | --- | --- |']);
  });
});

describe('表の中で打つ', () => {
  it('Tabで次のセル、Shift+Tabで前のセルへ移る。最後のセルから進むと、行が増える', () => {
    open(...TABLE.slice(0, 3), `| みかん | 80${CARET} |`);
    run(() => $onTab(true));
    expect(now()[3]).toBe(`| みかん${CARET} | 80 |`);
    open(...TABLE.slice(0, 3), `| みかん | 80${CARET} |`);
    run(() => $onTab(false));
    expect(now()).toEqual([...TABLE, `| ${CARET} | |`]);
  });

  it('Enterで下のセルへ移る。最後の行なら行が増え、空の行でもう一度押すと表の下へ出る', () => {
    open('| 名前 | 値段 |', '| --- | --- |', `| りんご | 10${CARET}0 |`, '| みかん | 80 |');
    run($onEnter);
    expect(now()[3]).toBe(`| みかん | 80${CARET} |`);
    open(...TABLE.slice(0, 3), `| みかん | 80${CARET} |`);
    run($onEnter);
    run($onEnter);
    expect(now()).toEqual([...TABLE, '', CARET]);
  });

  it('打った空白や記号で、行の形は変わらない', () => {
    open(`| ${CARET} | b |`, '| --- | --- |');
    for (const mark of ['#', '-', '1.', '[]']) {
      type(mark);
      expect(run($onSpace)).toBe(false);
      type(' ');
      expect(run($convertTypedSpace)).toBe(false);
    }
    expect(now()[0]).toBe(`| # - 1. [] ${CARET} | b |`);
    expect(run($canStyleLines)).toBe(false);
    run(() => $setLineStyle('heading1'));
    expect(run(() => $lines()[0]?.getType())).toBe('table-row');
  });

  it('セルの端で消しても、隣のセルとつながらない', () => {
    open('| a | ‸b |', '| --- | --- |', '| c | d |');
    expect(run($onBackspace)).toBe(true);
    open('| a‸ | b |', '| --- | --- |', '| c | d |');
    expect(run($onDelete)).toBe(true);
    expect(now()).toEqual(['| a‸ | b |', '| --- | --- |', '| c | d |']);
  });

  it('空の行の先頭で消すと、その行が消える', () => {
    open('| a | b |', '| --- | --- |', '| ‸ | |', '| c | d |');
    run($onBackspace);
    expect(now()).toEqual(['| a | b‸ |', '| --- | --- |', '| c | d |']);
  });

  it('表の隣の行は、表とつながらない。空の行なら消えて、カーソルが表に入る', () => {
    open(...TABLE, '', '‸下');
    run($onBackspace);
    expect(now()).toEqual([...TABLE.slice(0, 3), '| みかん | 80‸ |', '', '下']);
    open(...TABLE, '', '‸', '下');
    run($onBackspace);
    expect(now()).toEqual([...TABLE.slice(0, 3), '| みかん | 80‸ |', '', '下']);
    open('上‸', '', ...TABLE);
    run($onDelete);
    expect(now()).toEqual(['上‸', '', ...TABLE]);
  });

  it('「著者:: 〇〇」と書いても、欄には移らない', () => {
    open('| 著者:: 賢治‸ | b |', '| --- | --- |');
    expect(run(() => $readFactLine($caret()?.line as never))).toBe(null);
  });
});

describe('行と列', () => {
  it('行を足す、消す', () => {
    open('| a | b |', '| --: | --- |', '| c‸ | d |');
    run(() => $addRow('above'));
    expect(now()).toEqual(['| a | b |', '| ---: | --- |', '| ‸ | |', '| c | d |']);
    run($removeRow);
    run($removeRow);
    expect(now()).toEqual(['| a‸ | b |', '| ---: | --- |']);
    run($removeRow);
    expect(now()).toEqual(['‸']);
  });

  it('列を足す、消す、寄せる', () => {
    open('| a | b‸ |', '| --- | --- |', '| c | d |');
    run(() => $addColumn('left'));
    expect(now()).toEqual(['| a | ‸ | b |', '| --- | --- | --- |', '| c | | d |']);
    run(() => $alignColumn('center'));
    expect(now()[1]).toBe('| --- | :---: | --- |');
    run($removeColumn);
    run($removeColumn);
    expect(now().map((row) => row.replace(/‸/g, ''))).toEqual(['| a |', '| --- |', '| c |']);
    run($removeColumn);
    expect(now()).toEqual(['‸']);
  });

  it('表を消すと、空の行が残る', () => {
    open('上', '', ...TABLE.slice(0, 3), '| みかん | 80‸ |', '', '下');
    run($removeTable);
    expect(now()).toEqual(['上', '‸', '下']);
  });

  it('行を動かす。表の外とは、表ごと入れ替わる', () => {
    open('上', '', ...TABLE.slice(0, 3), '| みかん‸ | 80 |', '', '下');
    run(() => $moveLines('up'));
    expect(now()).toEqual([
      '上',
      '',
      '| 名前 | 値段 |',
      '| --- | --- |',
      '| みかん‸ | 80 |',
      '| りんご | 100 |',
      '',
      '下',
    ]);
    open('上', '', ...TABLE.slice(0, 3), '| みかん‸ | 80 |', '', '下');
    run(() => $moveLines('down'));
    expect(now()).toEqual(['上', '下', '', ...TABLE.slice(0, 3), '| みかん‸ | 80 |']);
    open('上‸', '', ...TABLE);
    run(() => $moveLines('down'));
    expect(now()).toEqual([...TABLE, '', '上‸']);
  });

  it('動かすと2つの表がつながるときは、動かさない', () => {
    const between = ['| a |', '| --- |', '', '間‸', '', '| b |', '| --- |'];
    open(...between);
    expect(run(() => $moveLines('down'))).toBe('');
    expect(run(() => $moveLines('up'))).toBe('');
    expect(now()).toEqual(between);
  });
});

describe('表をまたいで選ぶ', () => {
  it('表の中だけなら、文字だけを消す', () => {
    open('| 名‸前 | 値段 |', '| --- | --- |', '| りん‸ご | 100 |', '| みかん | 80 |');
    expect(run($isAcrossCells)).toBe(true);
    run($removeSelection);
    expect(now()).toEqual(['| 名‸ | |', '| --- | --- |', '| ご | 100 |', '| みかん | 80 |']);
  });

  it('外から選べば、すべて選んだ行は消え、途中の行は文字だけが消える', () => {
    open('上‸の行', '', '| 名前 | 値段 |', '| --- | --- |', '| りんご | 1‸00 |', '| みかん | 80 |');
    run($removeSelection);
    expect(now()).toEqual(['上‸', '', '| | 00 |', '| --- | --- |', '| みかん | 80 |']);
    open('| 名前 | 値段 |', '| --- | --- |', '| り‸んご | 100 |', '', '間', '下‸の行');
    run($removeSelection);
    expect(now()).toEqual(['| 名前 | 値段 |', '| --- | --- |', '| り‸ | |', '', 'の行']);
  });

  it('表を挟んで選べば、表ごと消えて、前後の行がつながる', () => {
    open('上‸の行', '', ...TABLE, '', '下‸の行');
    run($removeSelection);
    expect(now()).toEqual(['上‸の行']);
  });

  it('すべてを選べば、表も消える', () => {
    open('| ‸名前 | 値段 |', '| --- | --- |', '| りんご | 100‸ |');
    run($removeSelection);
    expect(now()).toEqual(['‸']);
  });

  it('2つの表の間を消しても、表はつながらない', () => {
    open('| a | b‸ |', '| --- | --- |', '', '間', '', '| ‸c | d |', '| --- | --- |');
    run($removeSelection);
    expect(run(() => $lines().map((line) => line.getType()))).toEqual([
      'table-row',
      'paragraph',
      'table-row',
    ]);
  });

  it('行をまたいで選んでBackspaceを押しても、表は壊れない', () => {
    open('| a | b‸b |', '| --- | --- |', '| c‸ | d |');
    expect(run($onBackspace)).toBe(true);
    expect(now()).toEqual(['| a | b‸ |', '| --- | --- |', '| | d |']);
  });
});

describe('表のコピーと貼り付け', () => {
  it('1つのセルの中なら文字だけ、いくつかのセルなら表になる', () => {
    open('| ‸**名前**‸ | 値段 |', '| --- | --- |');
    expect(run($copyAsMarkdown)).toBe('**名前**');
    open('| 名前 | ‸値段 | 数‸ |', '| --- | --: | --- |');
    expect(run($copyAsMarkdown)).toBe('| 値段 | 数 |\n| ---: | --- |');
    open('| 名前 | ‸値段 |', '| --- | --- |', '| りんご | 100‸ |');
    expect(run($copyAsMarkdown)).toBe('| | 値段 |\n| --- | --- |\n| りんご | 100 |');
  });

  it('文の途中に貼ると、前後の文字は上と下の行に分かれる', () => {
    open('前‸後');
    run(() => $insertMarkdown(TABLE.join('\n')));
    expect(now()).toEqual(['前', '', ...TABLE, '', '‸後']);
  });

  it('空の行に貼ると、下の行から続きを書ける', () => {
    open('上', '‸');
    run(() => $insertMarkdown(`${TABLE.join('\n')}\n`));
    expect(now()).toEqual(['上', '', ...TABLE, '', '‸']);
  });

  it('セルに表を貼ると、そのセルから順に入り、足りない行と列が増える', () => {
    open('| a | b |', '| --- | --- |', '| c | d‸ |');
    run(() => $insertMarkdown('| 1 | 2 |\n| --- | --- |\n| 3 | 4 |'));
    expect(now()).toEqual(['| a | b | |', '| --- | --- | --- |', '| c | 1 | 2 |', '| | 3 | 4‸ |']);
  });

  it('大きくなりすぎる表は、表のまま貼らず、文字だけにする', () => {
    const wide = `|${' x |'.repeat(200)}\n|${' --- |'.repeat(200)}`;
    open(...['| a |', '| --- |', '| b‸ |'], ...Array.from({ length: 100 }, () => '| c |'));
    run(() => $insertMarkdown(wide));
    const cells = run(() => $textLines().length);
    expect(cells).toBe(102);
    expect(now()[2]).toBe(`| b${'x '.repeat(200).trim()}‸ |`);
  });

  it('1行だけが長い、大きな表に列を足しても、ほかの行は増えない', () => {
    open(...['| a |', '| --- |', '| b‸ |'], ...Array.from({ length: 200 }, () => '| c |'));
    const wide = `|${' x |'.repeat(200)}\n|${' --- |'.repeat(200)}`;
    run(() => $lines()[0]?.replace($createLineNode(parseMarkdown(wide)[0] as Line)));
    run(() => {
      const last = $lines()[0]?.getLastChild();
      if ($isElementNode(last)) $placeCaret(last, 0);
      $addColumn('right');
    });
    expect(run(() => $textLines().length)).toBe(201 + 201);
  });

  it('セルにほかの文章を貼ると、1行につながる', () => {
    open('| a‸ | b |', '| --- | --- |');
    run(() => $insertMarkdown('# 見出し\n\n- **一**\n- 二\n'));
    expect(now()[0]).toBe('| a見出し **一** 二‸ | b |');
  });

  it('区切り線を貼っても、前後の文字とつながらない', () => {
    open('前‸後');
    run(() => $insertMarkdown('***'));
    expect(now()).toEqual(['前', '***', '‸後']);
  });
});

describe('チェックリストと番号', () => {
  it('「1. 」と「[] 」で始まる。日本語入力のままでもよい', () => {
    for (const [mark, line] of [
      ['1.', '1. 文'],
      ['3)', '3. 文'],
      ['１．', '1. 文'],
      ['[]', '- [ ] 文'],
      ['[ ]', '- [ ] 文'],
      ['[x]', '- [x] 文'],
      ['［］', '- [ ] 文'],
    ] as const) {
      open('‸');
      type(mark);
      expect(run($onSpace), mark).toBe(true);
      type('文');
      expect(now(), mark).toEqual([`${line}‸`]);
      open('‸');
      type(`${mark}　`);
      expect(run($convertTypedSpace), mark).toBe(true);
      expect(
        run(() => $lines()[0]?.getType()),
        mark,
      ).toMatch(/^(number|task)-line$/);
    }
    open('2026.‸');
    expect(run($onSpace)).toBe(false);
  });

  it('Enterで続き、空の行でもう一度押すと終わる。上の段が番号なら、番号に戻る', () => {
    open('1. 一‸');
    run($onEnter);
    type('二');
    expect(now()).toEqual(['1. 一', '2. 二‸']);
    open('- [x] 済み‸');
    run($onEnter);
    expect(now()).toEqual(['- [x] 済み', '- [ ] ‸']);
    open('1. 一', '   - 中', '   - ‸');
    run($onEnter);
    expect(now()).toEqual(['1. 一', '   - 中', '2. ‸']);
    open('1. 一', '2. ‸');
    run($onEnter);
    expect(now()).toEqual(['1. 一', '‸']);
  });

  it('済んだ行の先頭で改行しても、印は文字と一緒に残る', () => {
    open('- [x] ‸済み');
    run($onEnter);
    expect(now()).toEqual(['- [ ] ', '- [x] ‸済み']);
  });

  it('行頭のBackspaceと、Shift+Tabで、ふつうの行に戻る', () => {
    open('1. ‸一');
    run($onBackspace);
    expect(now()).toEqual(['‸一']);
    open('- [ ] 一', '  - [x] ‸二');
    run(() => $onTab(true));
    expect(now()).toEqual(['- [ ] 一', '- [x] ‸二']);
    run(() => $onTab(true));
    expect(now().at(-1)).toBe('‸‸二');
  });

  it('ボタンで変え、もう一度で戻す', () => {
    open('‸一', '- 二‸');
    run(() => $toggleLineStyle('number'));
    expect(run($selectedLineStyle)).toBe('number');
    expect(run($copyAsMarkdown)).toBe('1. 一\n2. 二');
    run(() => $toggleLineStyle('task'));
    expect(run($copyAsMarkdown)).toBe('- [ ] 一\n- [ ] 二');
    run(() => $toggleLineStyle('task'));
    expect(run($copyAsMarkdown)).toBe('一\n二');
  });
});

describe('区切り線', () => {
  it('「---」とEnterで引かれ、次の行から書ける', () => {
    open('上', '\\---‸');
    run($onEnter);
    expect(now()).toEqual(['上', '***', '‸']);
    open('上‸', '下');
    run($insertDivider);
    expect(now()).toEqual(['上', '***', '‸', '下']);
  });

  it('下の行の先頭か、上の行の終わりで消せる', () => {
    open('上', '***', '‸下');
    run($onBackspace);
    expect(now()).toEqual(['上', '‸下']);
    open('上‸', '***', '下');
    run($onDelete);
    expect(now()).toEqual(['上‸', '下']);
  });

  it('線の上で打つと、ふつうの行になる', () => {
    open('上', '***', '下');
    run(() => {
      const line = $lines()[1];
      if (line) $placeCaret(line, 0);
    });
    type('文');
    expect(now()).toEqual(['上', '文‸', '下']);
  });
});
