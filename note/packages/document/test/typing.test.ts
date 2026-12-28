import {
  $getRoot,
  $getSelection,
  $isRangeSelection,
  createEditor,
  type LexicalEditor,
} from 'lexical';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  $addRelation,
  $caret,
  $completeLink,
  $convertTypedMarkup,
  $convertTypedSpace,
  $copyAsMarkdown,
  $countLines,
  $createLineNode,
  $insertMarkdown,
  $isReferenceNode,
  $lines,
  $linkBeingTyped,
  $moveLines,
  $onBackspace,
  $onEnter,
  $onSpace,
  $onTab,
  $readLines,
  $removeRepeatedLine,
  $revertTypedMarkup,
  documentNodes,
  findRelation,
  formatMarkdown,
  isRelationName,
  parseMarkdown,
  readRelation,
  registerReferences,
} from '../src/index.ts';
import { $placeCaret, $setPoint } from '../src/positions.ts';

let editor: LexicalEditor;
const run = <T>(change: () => T): T => {
  let result: T | undefined;
  const apply = () => {
    result = change();
  };
  editor.update(apply, { discrete: true });
  return result as T;
};

/** 本文を用意する。| はカーソルの位置。 */
function open(markdown: string): void {
  run(() => {
    let caret: [number, number] | null = null;
    const lines = parseMarkdown(markdown).map((line, row) => {
      let offset = 0;
      const spans = line.spans.map((span) => {
        const at = span.text.indexOf('|');
        if (at !== -1) caret = [row, offset + at];
        offset += span.text.length;
        return { ...span, text: span.text.replace('|', '') };
      });
      return { ...line, spans };
    });
    $getRoot()
      .clear()
      .append(...lines.map($createLineNode));
    if (!caret) return;
    const [row, offset] = caret as [number, number];
    const line = $lines()[row];
    if (line) $placeCaret(line, offset);
  });
}

function type(text: string): void {
  for (const char of text) {
    run(() => {
      const selection = $getSelection();
      if ($isRangeSelection(selection)) selection.insertText(char);
    });
  }
}

const markdown = () => editor.getEditorState().read(() => formatMarkdown($readLines()));
const caretAt = () => editor.getEditorState().read(() => $caret()?.offset);
const references = () =>
  editor.getEditorState().read(() =>
    $lines().flatMap((line) =>
      line
        .getChildren()
        .filter($isReferenceNode)
        .map((node) => node.getTextContent()),
    ),
  );

beforeEach(() => {
  editor = createEditor({
    nodes: [...documentNodes],
    onError: (error) => {
      throw error;
    },
  });
  registerReferences(editor);
});

describe('リンク', () => {
  it('閉じかっこを打つとリンクになり、続きはふつうの文字になる', () => {
    open('これは|');
    type('[[宮沢賢治]]');
    expect(references()).toEqual(['[[宮沢賢治]]']);
    type('の本');
    expect(references()).toEqual(['[[宮沢賢治]]']);
    expect(markdown()).toBe('これは[[宮沢賢治]]の本');
  });

  it('リンクの中の文字を直すと、リンクのまま行き先が変わる', () => {
    open('[[宮沢|]]と');
    type('賢治');
    expect(references()).toEqual(['[[宮沢賢治]]']);
    expect(caretAt()).toBe(6);
  });

  it('かっこを1つ消すと、ただの文字に戻る。打ち直せば、またリンクになる', () => {
    open('[[宮沢]]|の');
    run(() => {
      const selection = $getSelection();
      if ($isRangeSelection(selection)) {
        selection.anchor.offset > 0 &&
          selection.setTextNodeRange(
            selection.anchor.getNode() as never,
            selection.anchor.offset - 1,
            selection.anchor.getNode() as never,
            selection.anchor.offset,
          );
        selection.removeText();
      }
    });
    expect(references()).toEqual([]);
    expect(caretAt()).toBe(5);
    type(']');
    expect(references()).toEqual(['[[宮沢]]']);
    expect(markdown()).toBe('[[宮沢]]の');
  });

  it('隣り合う同じリンクは、1つにまとまらない', () => {
    open('|');
    type('[[a]][[a]]');
    expect(references()).toEqual(['[[a]]', '[[a]]']);
  });

  it('URL、名前つきのURL、アイコン、画像も読む。コードの中では読まない', () => {
    open('|');
    type('https://example.com/a?b=1。[公式](https://e.com)[[alice.icon]]![](https://e.com/i.png)');
    expect(references()).toEqual([
      'https://example.com/a?b=1',
      '[公式](https://e.com)',
      '[[alice.icon]]',
      '![](https://e.com/i.png)',
    ]);
    open('`[[a]]`\n```\n[[b]]\n```');
    expect(references()).toEqual([]);
  });
});

describe('行頭の記号', () => {
  const space = () => run($onSpace) || type(' ');

  it('空白と「- 」で字下げ、「# 」で見出しになる', () => {
    open('|本文');
    space();
    expect(markdown()).toBe('- 本文');
    space();
    expect(markdown()).toBe('  - 本文');
    open('|');
    type('-');
    space();
    type('項目');
    expect(markdown()).toBe('- 項目');
    open('|');
    type('##');
    space();
    type('題');
    expect(markdown()).toBe('## 題');
  });

  it('途中の空白は、ただの空白', () => {
    open('a|b');
    space();
    expect(markdown()).toBe('a bが'.replace('が', ''));
  });

  it('Backspaceで、字下げ、見出しの順に戻る。最後はいつもの動きに任せる', () => {
    open('  - ## |題');
    expect(run($onBackspace)).toBe(true);
    expect(run($onBackspace)).toBe(true);
    expect(markdown()).toBe('## 題');
    expect(run($onBackspace)).toBe(true);
    expect(markdown()).toBe('題');
    expect(run($onBackspace)).toBe(false);
  });

  it('空の箇条書きでEnterを押すと、1段戻る', () => {
    open('- a\n  - |');
    expect(run($onEnter)).toBe(true);
    expect(markdown()).toBe('- a\n- ');
  });

  it('Tabで選んだ行をまとめて字下げする', () => {
    open('a\nb\nc');
    run(() => {
      const [a, b] = $lines();
      const selection = a?.select(0, 0);
      if (selection && b) $setPoint(selection.focus, b, 1);
      $onTab(false);
    });
    expect(markdown()).toBe('- a\n- b\nc');
  });

  it('行を上下に動かす。端では何もしない', () => {
    open('a\nb|\nc');
    run(() => $moveLines('up'));
    expect(markdown()).toBe('b\na\nc');
    run(() => $moveLines('up'));
    expect(markdown()).toBe('b\na\nc');
    run(() => $moveLines('down'));
    run(() => $moveLines('down'));
    expect(markdown()).toBe('a\nc\nb');
  });
});

describe('コード', () => {
  it('```とEnterで始まり、字下げを引き継ぎ、空の行のEnterで終わる', () => {
    open('|');
    type('```ts');
    run($onEnter);
    type('if (a) {');
    run($onEnter);
    run(() => $onTab(false));
    type('b();');
    run($onEnter);
    expect(caretAt()).toBe(2);
    run(() => $onBackspace());
    type('// [[x]]');
    run($onEnter);
    expect(markdown()).toBe('```ts\nif (a) {\n  b();\n  // [[x]]\n  \n```');
    run(() => {
      const last = $lines().at(-1);
      last?.clear();
      last?.select(0, 0);
    });
    run($onEnter);
    type('外');
    expect(markdown()).toBe('```ts\nif (a) {\n  b();\n  // [[x]]\n```\n外');
  });
});

describe('字下げしたコード', () => {
  it('引き継いだ空白だけの行も、空の行として終わる', () => {
    open('|');
    type('```');
    run($onEnter);
    type('  a');
    run($onEnter);
    run($onEnter);
    type('外');
    expect(markdown()).toBe('```\n  a\n```\n外');
  });
});

describe('太字などの記号', () => {
  it.each([
    ['**太い**', '**太い**'],
    ['*斜め*', '*斜め*'],
    ['~~消す~~', '~~消す~~'],
    ['`code`', '`code`'],
    ['**[[リンク]]を含む**', '**[[リンク]]を含む**'],
  ])('%s が書式に変わり、続きはふつうの文字になる', (typed, expected) => {
    open('前|');
    type(typed);
    expect(run($convertTypedMarkup)).not.toBeNull();
    const text = editor.getEditorState().read(() => $getRoot().getTextContent());
    expect(text).toBe(`前${typed.replace(/\*\*|~~|[*`]/g, '')}`);
    type('後');
    expect(markdown()).toBe(`前${expected}後`);
  });

  it('直後に戻すと、記号つきの文字になる', () => {
    open('前|後');
    type('**太い**');
    const typed = run($convertTypedMarkup);
    expect(run(() => typed && $revertTypedMarkup(typed))).toBe(true);
    expect(markdown()).toBe('前\\*\\*太い\\*\\*後');
    expect(caretAt()).toBe(7);
  });

  it('掛け算や、開いていない記号は変えない', () => {
    for (const text of ['2 * 3 *', '**', 'a**', '* a*', '`[[x]]']) {
      open('|');
      type(text);
      expect(run($convertTypedMarkup), text).toBeNull();
    }
  });
});

describe('コピーと貼り付け', () => {
  const select = (from: [number, number], to: [number, number]) =>
    run(() => {
      const [a, b] = [$lines()[from[0]], $lines()[to[0]]];
      const selection = a?.select(0, 0);
      if (!selection || !a || !b) return;
      $setPoint(selection.anchor, a, from[1]);
      $setPoint(selection.focus, b, to[1]);
    });

  it('Markdownでコピーする。深い箇条書きは、浅い段に寄せる', () => {
    open('# 題\n- **太い**字\n    - 孫\n    - 孫2');
    select([0, 0], [1, 3]);
    expect(run($copyAsMarkdown)).toBe('# 題\n- **太い**字');
    select([1, 1], [1, 3]);
    expect(run($copyAsMarkdown)).toBe('**い**字');
    select([3, 2], [2, 0]);
    expect(run($copyAsMarkdown)).toBe('- 孫\n- 孫2');
  });

  it('途中に貼っても、前後の文字とカーソルが正しい', () => {
    open('- 前|後');
    run(() => $insertMarkdown('**太**'));
    type('_');
    expect(markdown()).toBe('- 前**太**\\_後');

    open('- 前|後');
    run(() => $insertMarkdown('一\n- 二\n三'));
    type('_');
    expect(markdown()).toBe('- 前一\n  - 二\n- 三\\_後');
  });

  it('空の行に貼ると、見出しやコードの形ごと入る', () => {
    open('|');
    run(() => $insertMarkdown('## 題\n```js\na\nb\n```\n'));
    expect(markdown()).toBe('## 題\n```js\na\nb\n```');
  });

  it('コードの中に貼ると、記号も文字のまま入る', () => {
    open('```\na|\n```');
    run(() => $insertMarkdown('# b\n[[c]]'));
    expect(markdown()).toBe('```\na# b\n[[c]]\n```');
    expect(references()).toEqual([]);
  });
});

describe('あとから変える空白', () => {
  it('全角の空白でも、字下げや見出しになる', () => {
    for (const [typed, markdown] of [
      ['　|', '- '],
      [' |', '- '],
      ['-　|', '- '],
      ['##　|', '## '],
    ] as const) {
      open('|');
      run(() => {
        const [line] = $lines();
        if (!line) return;
        const selection = $getSelection();
        if ($isRangeSelection(selection)) selection.insertText(typed.replace('|', ''));
      });
      expect(run($convertTypedSpace)).toBe(true);
      expect(run(() => formatMarkdown($readLines())).trim()).toBe(markdown.trim());
    }
  });

  it('文の途中の空白は、そのまま', () => {
    open('あ |い');
    expect(run($convertTypedSpace)).toBe(false);
  });
});

describe('リンクの候補', () => {
  it('書きかけのリンクの文字がわかる', () => {
    for (const [source, typed] of [
      ['見て [[|', ''],
      ['見て [[読書 メ|', '読書 メ'],
      ['[[読|書]]', '読'],
      ['[[読書]]|', null],
      ['[読|', null],
      ['`[[読|`', null],
    ] as const) {
      open(source);
      expect(run($linkBeingTyped)?.typed ?? null, source).toBe(typed);
    }
  });

  it('行頭の関係名もわかる', () => {
    open('著者:: [[夏|');
    expect(run($linkBeingTyped)).toEqual({ typed: '夏', relation: '著者' });
    open('[[本]]の著者:: [[夏|');
    expect(run($linkBeingTyped)?.relation).toBe('');
  });

  it('選ぶと、閉じるかっこまで入り、続きから書ける', () => {
    for (const [source, result] of [
      ['見て [[読| という本', '見て [[読書メモ]] という本'],
      ['見て [[読|んだ本]] です', '見て [[読書メモ]] です'],
    ] as const) {
      open(source);
      expect(run(() => $completeLink('読書メモ'))).toBe(true);
      expect(run(() => formatMarkdown($readLines()))).toBe(result);
      expect(run($caret)?.offset).toBe('見て [[読書メモ]]'.length);
      expect(run(() => $lines()[0]?.getChildren().filter($isReferenceNode).length)).toBe(1);
    }
  });
});

describe('関係名', () => {
  it('行頭の「関係名::」だけを読む。日本語入力のままの「：：」も読む', () => {
    for (const [text, name] of [
      ['著者:: [[夏目漱石]]', '著者'],
      ['著者：：[[夏目漱石]]', '著者'],
      ['  読んだ 日 :: 今日', '読んだ 日'],
      ['type:: [[本]]', 'type'],
      ['著者:', null],
      ['std::vector', null],
      [':: [[x]]', null],
      ['[[著者]]:: [[夏目漱石]]', null],
    ] as const) {
      expect(readRelation(text), text).toBe(name);
    }
    expect(findRelation('  著者:: x')).toEqual({ name: '著者', start: 2, end: 4, stop: 6 });
  });

  it('使える名前かどうかを、書いたときと同じ決まりで答える', () => {
    for (const name of ['著者', '読んだ 日', 'a']) expect(isRelationName(name)).toBe(true);
    for (const name of ['', ' 著者', '12:30', '：', 'あ'.repeat(42)]) {
      expect(isRelationName(name), name).toBe(false);
    }
  });
});

describe('二重になった行', () => {
  it('後ろのほうだけを消し、1つしかなければ何もしない', () => {
    open('い|\nろ\nい\nは');
    expect(run(() => $countLines('い'))).toBe(2);
    run(() => $removeRepeatedLine('い'));
    expect(markdown()).toBe('い\nろ\nは');
    run(() => $removeRepeatedLine('い'));
    expect(markdown()).toBe('い\nろ\nは');
  });

  it('動かすと、またいだ行の文字がわかる', () => {
    open('い\nろ|\nは');
    expect(run(() => $moveLines('up'))).toBe('い');
    expect(run(() => $moveLines('up'))).toBe('');
    expect(markdown()).toBe('ろ\nい\nは');
  });
});

describe('つながりの提案を足す', () => {
  const add = (source: string) => {
    open(source);
    run(() => $addRelation('著者', '宮沢賢治'));
    return markdown();
  };

  it('名前つきリンクが並んでいれば、その続きに足す', () => {
    expect(add('type:: [[本]]\n舞台:: [[宇宙]]\n感想')).toBe(
      'type:: [[本]]\n舞台:: [[宇宙]]\n著者:: [[宮沢賢治]]\n感想',
    );
  });

  it('なければ本文の終わりに足し、終わりの空行に入れる', () => {
    expect(add('感想')).toBe('感想\n著者:: [[宮沢賢治]]');
    expect(add('感想\n')).toBe('感想\n著者:: [[宮沢賢治]]');
    expect(add('')).toBe('著者:: [[宮沢賢治]]');
    expect(references()).toEqual(['[[宮沢賢治]]']);
  });

  it('カーソルは動かさない', () => {
    open('感|想');
    run(() => $addRelation('著者', '宮沢賢治'));
    expect(caretAt()).toBe(1);
  });
});
