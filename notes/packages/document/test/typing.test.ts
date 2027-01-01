import { createYDoc } from '@lexical/y';
import {
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $setSelection,
  createEditor,
  type LexicalEditor,
} from 'lexical';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  $canLinkSelection,
  $caret,
  $commandBeingTyped,
  $completeLink,
  $completeMention,
  $convertTypedSpace,
  $copyAsMarkdown,
  $countLines,
  $createLineNode,
  $insertImage,
  $insertImages,
  $insertMarkdown,
  $isReferenceNode,
  $lines,
  $linkBeingTyped,
  $linkSelection,
  $mentionBeingTyped,
  $mentionJustTyped,
  $moveLines,
  $onBackspace,
  $onEnter,
  $onSpace,
  $onTab,
  $readLines,
  $removeImage,
  $removeRepeatedLine,
  $requestAtCaret,
  $selectedFormats,
  $selectedLineStyle,
  $setLineStyle,
  $takeCommand,
  $takeFactLine,
  $toggleLineStyle,
  $toggleSelectedFormat,
  $turnIntoImage,
  documentNodes,
  FactsStore,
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

describe('メンション', () => {
  const targets = () =>
    editor.getEditorState().read(() =>
      $lines().flatMap((line) =>
        line
          .getChildren()
          .filter($isReferenceNode)
          .map((node) => node.getTarget()),
      ),
    );

  it('AI、ユーザー名、エージェントのノートを読む。空白を含む名前も、終わりがわかる', () => {
    open('|');
    type('@AIこれを直して。@yoseioさん、＠健太 へ。@[[調べもの 係]]に頼む');
    expect(references()).toEqual(['@AI', '@yoseio', '＠健太', '@[[調べもの 係]]']);
    expect(targets()).toEqual([
      { kind: 'mention', name: 'AI' },
      { kind: 'mention', name: 'yoseio' },
      { kind: 'mention', name: '健太' },
      { kind: 'note', title: '調べもの 係', isMention: true },
    ]);
    expect(markdown()).toBe('@AIこれを直して。@yoseioさん、＠健太 へ。@[[調べもの 係]]に頼む');
  });

  it('メールアドレス、URL、コードの中では読まない', () => {
    open('|');
    type('a.b+c@example.com と https://example.com/@alice');
    expect(references()).toEqual(['https://example.com/@alice']);
    open('`@AI`\n```\n@AI\n```\na@[[b]]');
    expect(references()).toEqual(['[[b]]']);
  });

  it('頼む相手は、先に書かれた、頼めるメンション。行の途中では返さない', () => {
    const askedAt = (source: string, agents: string[]) => {
      open(source);
      return run(() =>
        $requestAtCaret(({ agent }) => agent === null || agents.includes(agent))?.getTextContent(),
      );
    };
    expect(askedAt('@健太 @[[メモ]] @[[係]] @AI お願い|', ['係'])).toBe('@[[係]]');
    expect(askedAt('お願い @AI|  ', [])).toBe('@AI');
    expect(askedAt('@AI お|願い', [])).toBeUndefined();
    expect(askedAt('@健太 @[[メモ]] [[AI.icon]] お願い|', ['係'])).toBeUndefined();
  });

  it('「@」のあとの文字がわかり、選ぶとメンションになって、続きから書ける', () => {
    for (const [source, typed] of [
      ['@|', ''],
      ['これを＠しら|', 'しら'],
      ['@AI |', null],
      ['a@|', null],
      ['@[[調|', null],
      ['`@a|`', null],
    ] as const) {
      open(source);
      expect(run($mentionBeingTyped), source).toBe(typed);
    }
    open('これを＠しら|');
    expect(run(() => $completeMention('@[[調べもの係]]'))).toBe(true);
    type('お願い');
    expect(markdown()).toBe('これを@[[調べもの係]] お願い');
    open('@y| さん');
    run(() => $completeMention('@yoseio'));
    type('、');
    expect(markdown()).toBe('@yoseio 、さん');
  });

  it('選ばずに名前を打って空白を入れても、その空白を残して、メンションにできる', () => {
    for (const [source, typed] of [
      ['@調べもの係 |', '調べもの係'],
      ['これを＠係\u3000|を', '係'],
      ['@係|', null],
      ['@ |', null],
      ['a@b |', null],
      ['`@係` |', null],
      ['@係  |', null],
    ] as const) {
      open(source);
      expect(run($mentionJustTyped), source).toBe(typed);
    }
    open('これを＠調べもの係 |');
    expect(run(() => $completeMention('@[[調べもの係]]'))).toBe(true);
    type('お願い');
    expect(markdown()).toBe('これを@[[調べもの係]] お願い');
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

const select = (from: [number, number], to: [number, number]) =>
  run(() => {
    const [a, b] = [$lines()[from[0]], $lines()[to[0]]];
    const selection = a?.select(0, 0);
    if (!selection || !a || !b) return;
    $setPoint(selection.anchor, a, from[1]);
    $setPoint(selection.focus, b, to[1]);
  });

describe('選んだ文字の書式', () => {
  it('打った記号は、文字のまま残る', () => {
    open('|');
    type('**太い** `a`');
    expect(markdown()).toBe('\\*\\*太い\\*\\* \\`a\\`');
  });

  it.each([
    ['bold', '前**太い**後'],
    ['italic', '前*太い*後'],
    ['strikethrough', '前~~太い~~後'],
    ['code', '前`太い`後'],
  ] as const)('%s を付けて、もう一度で外す。選んだ範囲は変わらない', (format, expected) => {
    open('前太い後');
    select([0, 3], [0, 1]);
    run(() => $toggleSelectedFormat(format));
    expect(markdown()).toBe(expected);
    expect(run($selectedFormats)).toEqual([format]);
    expect(run($copyAsMarkdown)).toBe(expected.slice(1, -1));
    run(() => $toggleSelectedFormat(format));
    expect(markdown()).toBe('前太い後');
  });

  it('一部だけに付いていれば、全体に付ける。行をまたいでもよく、コードの行は変えない', () => {
    open('**あ**い\n```\nうえ\n```\nおか');
    select([0, 0], [2, 1]);
    expect(run($selectedFormats)).toEqual([]);
    run(() => $toggleSelectedFormat('bold'));
    expect(markdown()).toBe('**あい**\n```\nうえ\n```\n**お**か');
    select([1, 0], [1, 2]);
    expect(run($selectedFormats)).toBeNull();
  });

  it('リンクの一部を選んだら、リンク全体に付ける。コードにすると、リンクではなくなる', () => {
    open('見て[[夏目漱石]]を');
    select([0, 5], [0, 6]);
    run(() => $toggleSelectedFormat('bold'));
    expect(markdown()).toBe('見て**[[夏目漱石]]**を');
    run(() => $toggleSelectedFormat('bold'));
    select([0, 2], [0, 10]);
    run(() => $toggleSelectedFormat('code'));
    expect(references()).toEqual([]);
    run(() => $toggleSelectedFormat('code'));
    expect(references()).toEqual(['[[夏目漱石]]']);
  });

  it('太字で終わる行の次は、ふつうの文字から始まる', () => {
    open('**太い**');
    select([0, 2], [0, 2]);
    run($onEnter);
    type('次');
    expect(markdown()).toBe('**太い**\n次');
  });

  it('選んだ文字をリンクにする。リンクを含むときと、行をまたぐときはできない', () => {
    open('あ 夏目漱石 い');
    select([0, 1], [0, 7]);
    run($linkSelection);
    expect(references()).toEqual(['[[夏目漱石]]']);
    expect(markdown()).toBe('あ [[夏目漱石]] い');
    expect(caretAt()).toBe(10);
    select([0, 0], [0, 12]);
    expect(run($canLinkSelection)).toBe(false);
    open('あ\nい');
    select([0, 0], [1, 1]);
    expect(run($canLinkSelection)).toBe(false);
  });
});

describe('行の形', () => {
  it('選んだ行をまとめて変え、もう一度で戻す', () => {
    open('**あ**\nい\nう');
    select([0, 0], [1, 1]);
    for (const [style, expected] of [
      ['quote', '> **あ**\n> い\nう'],
      ['bullet', '- **あ**\n- い\nう'],
      ['heading1', '# **あ**\n# い\nう'],
    ] as const) {
      run(() => $toggleLineStyle(style));
      expect(markdown()).toBe(expected);
      expect(run($selectedLineStyle)).toBe(style);
      expect(run($copyAsMarkdown)).toBe(expected.slice(0, -2));
      run(() => $toggleLineStyle(style));
      expect(markdown()).toBe('**あ**\nい\nう');
    }
  });

  it('箇条書きの中の引用は、引用だけをやめる', () => {
    open('- a\n  - b|');
    run(() => $toggleLineStyle('quote'));
    expect(markdown()).toBe('- a\n  - > b');
    run(() => $toggleLineStyle('quote'));
    expect(markdown()).toBe('- a\n  - b');
  });

  it('コードにすると書式とリンクが外れ、戻すとリンクになる', () => {
    open('**太**[[a]]|');
    run(() => $setLineStyle('code'));
    expect(markdown()).toBe('```\n太[[a]]\n```');
    expect(references()).toEqual([]);
    expect(caretAt()).toBe(6);
    run(() => $setLineStyle('text'));
    expect(markdown()).toBe('太[[a]]');
    expect(references()).toEqual(['[[a]]']);
  });
});

describe('引用', () => {
  const space = () => run($onSpace) || type(' ');

  it.each(['>', '＞'])('「%s」と空白で始まり、Enterで続き、空の行のEnterで終わる', (mark) => {
    open('|');
    type(mark);
    space();
    type('一[[a]]');
    run($onEnter);
    type('二');
    run($onEnter);
    run($onEnter);
    type('外');
    expect(markdown()).toBe('> 一[[a]]\n> 二\n外');
    expect(references()).toEqual(['[[a]]']);
  });

  it('途中で分けても引用が続き、行頭のBackspaceで引用をやめる', () => {
    open('> あ|い');
    run($onEnter);
    expect(markdown()).toBe('> あ\n> い');
    expect(caretAt()).toBe(0);
    expect(run($onBackspace)).toBe(true);
    expect(markdown()).toBe('> あ\nい');
  });

  it('引用の中に貼った文は、引用になる', () => {
    open('> |');
    run(() => $insertMarkdown('一\n二'));
    expect(markdown()).toBe('> 一\n> 二');
  });
});

describe('「/」のメニュー', () => {
  it('行頭か空白のあとの「/」だけで開く', () => {
    for (const [source, typed] of [
      ['/|', ''],
      ['／いんよう|', 'いんよう'],
      ['文 /見|', '見'],
      ['1/2|', null],
      ['https://a|', null],
      ['/a b|', null],
      ['`/a|`', null],
    ] as const) {
      open(source);
      expect(run($commandBeingTyped), source).toBe(typed);
    }
  });

  it('選ぶと「/…」が消え、残りの文字はそのまま', () => {
    open('文 /引用|の後');
    expect(run($takeCommand)).toBe(true);
    run(() => $setLineStyle('quote'));
    type('。');
    expect(markdown()).toBe('> 文 。の後');
  });
});

describe('画像', () => {
  const url = 'https://e.com/a.png';
  const paste = (text = url) => {
    run(() => $insertMarkdown(text));
    return run(() => $turnIntoImage(text));
  };

  it('空の行に画像のURLを貼ると画像になり、次の行から続きを書ける', () => {
    open('|');
    expect(paste()).toBe(true);
    type('続き');
    expect(markdown()).toBe(`![](${url})\n続き`);
    expect(references()).toEqual([`![](${url})`]);
  });

  it('下に空の行があれば、行を増やさずにそこへ進む', () => {
    open('- |\n- \n末尾');
    expect(paste()).toBe(true);
    type('続き');
    expect(markdown()).toBe(`- ![](${url})\n- 続き\n末尾`);
  });

  it('文の途中に貼ると、同じ行に入る', () => {
    open('表紙:: |');
    expect(paste()).toBe(true);
    expect(markdown()).toBe(`表紙:: ![](${url})`);
    type('、');
    expect(markdown()).toBe(`表紙:: ![](${url})、`);
  });

  it.each([
    ['[公式](|', url],
    ['![](|)', url],
    ['|', 'https://e.com/note'],
    ['|abc', url],
  ])('%s に %s を貼っても、画像に変えない', (source, text) => {
    open(source);
    expect(paste(text)).toBe(false);
    expect(markdown()).toBe(source.replace('|', text));
  });

  it('コードの中では、画像にしない', () => {
    open('```\n|\n```');
    expect(paste()).toBe(false);
    expect(run(() => $insertImage(url))).toBe(false);
    expect(markdown()).toBe(`\`\`\`\n${url}\n\`\`\``);
  });

  it('URLを渡して入れるときは、画像と分からないURLでも画像にする', () => {
    open('|');
    expect(run(() => $insertImage('https://e.com/cover?id=1'))).toBe(true);
    expect(markdown()).toBe('![](https://e.com/cover?id=1)\n');
    expect(run(() => $insertImage('表紙'))).toBe(false);
  });

  const stored = ['1', '2'].map((n) => `/files/0198c0de-0000-7000-8000-00000000000${n}`);
  const [first = '', second = ''] = stored;
  const insert = () => run(() => $insertImages(stored));

  it('いくつかの画像は、1行に1つずつ並べ、選んでいた文字と置き換える', () => {
    open('前\n|\n後');
    expect(insert()).toBe(true);
    type('続き');
    expect(markdown()).toBe(`前\n![](${first})\n![](${second})\n続き\n後`);
    open('あいう');
    select([0, 1], [0, 2]);
    expect(insert()).toBe(true);
    expect(markdown()).toBe(`あ![](${first})![](${second})う`);
  });

  it('カーソルがなければ、本文の終わりに入れる', () => {
    for (const [before, after] of [
      ['文', '文\n'],
      ['文\n', '文\n'],
      ['```\na\n```', '```\na\n```\n'],
      ['| a |\n| --- |', '| a |\n| --- |\n\n'],
    ] as const) {
      open(before);
      run(() => $setSelection(null));
      expect(insert()).toBe(true);
      expect(markdown()).toBe(`${after}![](${first})\n![](${second})\n`);
    }
    open('```\n|a\n```');
    expect(insert()).toBe(false);
    expect(markdown()).toBe('```\na\n```');
  });

  it('送れなかった画像を外すと、入れる前と同じ行に戻る', () => {
    open('前\n|\n後');
    insert();
    type('続き');
    run(() => $removeImage(first));
    run(() => $removeImage(second));
    expect(markdown()).toBe('前\n続き\n後');
    expect(caretAt()).toBe(2);
  });

  it('送れなかった画像だけを、表の中からも外す', () => {
    open(`文![](${first})字\n[残す](${first})\n- ![](${second})\n| ![](${first}) |\n| --- |`);
    run(() => $removeImage(first));
    expect(markdown()).toBe(`文字\n[残す](${first})\n- ![](${second})\n\n| |\n| --- |`);
  });
});

describe('コピーと貼り付け', () => {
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
      ['＞　|', '> '],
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

describe('「名前:: 値」の行を欄に移す', () => {
  const take = (source: string) => {
    open(source);
    const facts = new FactsStore(createYDoc());
    const name = run(() => {
      const line = $caret()?.line;
      return line ? $takeFactLine(line, facts) : null;
    });
    return { name, facts: facts.read(), rest: markdown() };
  };

  it('欄に入れ、行は空にして、カーソルを残す', () => {
    expect(take('あ\n著者:: [[宮沢賢治]]|\nい')).toEqual({
      name: '著者',
      facts: { type: null, properties: [{ name: '著者', values: ['[[宮沢賢治]]'] }] },
      rest: 'あ\n\nい',
    });
    expect(run($caret)?.offset).toBe(0);
    expect(take('type:: 本|').facts.type).toBe('本');
  });

  it('値がまだないか、型を2つ書いた行は、そのままにする', () => {
    for (const source of ['著者::|', '型:: [[本]] [[漫画]]|', '- 著者:: [[A]]|', 'ふつうの文|']) {
      expect(take(source)).toEqual({
        name: null,
        facts: { type: null, properties: [] },
        rest: source.replace('|', ''),
      });
    }
  });
});
