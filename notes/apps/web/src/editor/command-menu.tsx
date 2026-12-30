import { AI_NAME } from '@brainoid/contract';
import {
  $cellPlace,
  $insertDivider,
  $insertTable,
  $setLineStyle,
  $takeCommand,
  iconLink,
  type LineStyle,
  mention,
} from '@brainoid/document';
import { $getSelection, $isRangeSelection, $onUpdate, type LexicalEditor } from 'lexical';
import { useCallback } from 'react';
import { type Choice, ChoiceList } from './choice-list.tsx';
import type { OpenTyping } from './note-editor.ts';
import { TABLE_COMMANDS } from './table-commands.ts';

interface CommandMenuProps {
  editor: LexicalEditor;
  command: OpenTyping;
  username: string;
  canAsk: boolean;
  /** 「画像」を選んだ。URLを書く欄を開く。 */
  onImage: () => void;
  onClose: () => void;
}

interface Command extends Choice {
  /** 名前のほかに、この言葉で始まっても見つかる。 */
  words: readonly string[];
  $run: () => void;
}

/** 「/」で開くメニュー。右側に記号も出して、慣れたらメニューなしで書けるようにする。 */
export function CommandMenu(props: CommandMenuProps) {
  const { editor, command, username, canAsk, onImage, onClose } = props;
  const $pick = useCallback(({ $run }: Command) => {
    if ($takeCommand()) $run();
  }, []);
  const isInTable = editor.getEditorState().read(() => $cellPlace() !== null);
  const inline = listInline(username, canAsk, onImage);
  return (
    <ChoiceList
      editor={editor}
      label="入れるもの"
      choices={find(
        command.typed,
        isInTable ? [...TABLE_COMMANDS, ...inline] : [...BLOCKS, ...inline],
      )}
      typed={command.typed}
      left={command.left}
      top={command.top}
      $pick={$pick}
      onClose={onClose}
    />
  );
}

const line = (
  name: string,
  style: LineStyle,
  hint: string | undefined,
  ...words: string[]
): Command => ({ name, hint, words, $run: () => $setLineStyle(style) });

/** 行の形を変えるもの。表の中では使えない。 */
const BLOCKS: readonly Command[] = [
  line('箇条書き', 'bullet', '- と空白', 'かじょうがき', 'kajougaki', 'リスト', 'list', 'bullet'),
  line('番号付きリスト', 'number', '1. と空白', 'ばんごう', 'bangou', 'リスト', 'list', 'number'),
  line(
    'チェックリスト',
    'task',
    '[] と空白',
    'ちぇっく',
    'リスト',
    'check',
    'todo',
    'task',
    'list',
  ),
  {
    name: '表',
    hint: '| a | b | とEnter',
    words: ['ひょう', 'hyou', 'テーブル', 'てーぶる', 'table'],
    $run: $insertTable,
  },
  line('引用', 'quote', '> と空白', 'いんよう', 'inyou', 'quote'),
  line('大見出し', 'heading1', '# と空白', 'おおみだし', 'みだし', 'midashi', 'heading', 'h1'),
  line('中見出し', 'heading2', '## と空白', 'ちゅうみだし', 'みだし', 'midashi', 'heading', 'h2'),
  line('小見出し', 'heading3', '### と空白', 'こみだし', 'みだし', 'midashi', 'heading', 'h3'),
  line('コードブロック', 'code', '``` とEnter', 'こーど', 'code'),
  {
    name: '区切り線',
    hint: '--- とEnter',
    words: ['くぎりせん', 'kugirisen', 'せん', '線', 'divider', 'line', 'hr'],
    $run: $insertDivider,
  },
  line('ふつうの行', 'text', undefined, 'ふつう', 'futsuu', 'text'),
];

/** 文字の途中にも入れられるもの。 */
function listInline(username: string, canAsk: boolean, onImage: () => void): Command[] {
  const text = (
    name: string,
    hint: string | undefined,
    insert: () => string,
    ...words: string[]
  ) => ({
    name,
    hint,
    words,
    $run: () => {
      const selection = $getSelection();
      if ($isRangeSelection(selection)) selection.insertText(insert());
    },
  });
  return [
    text('ノートへのリンク', '[[', () => '[[', 'りんく', 'リンク', 'link', 'note'),
    {
      name: '画像',
      hint: 'URLを貼り付け',
      words: ['がぞう', 'gazou', 'しゃしん', '写真', 'image', 'img', 'photo'],
      $run: () => $onUpdate(onImage),
    },
    ...(canAsk
      ? [
          text(
            'AIに聞く',
            mention(AI_NAME),
            () => `${mention(AI_NAME)} `,
            'えーあい',
            'きく',
            'ask',
          ),
        ]
      : []),
    text(
      'メンション',
      '@',
      () => '@',
      'めんしょん',
      'mention',
      'ひと',
      '人',
      'えーじぇんと',
      'エージェント',
      'agent',
    ),
    text(
      '自分のアイコン',
      'Ctrl+I',
      () => `${iconLink(username)} `,
      'あいこん',
      'アイコン',
      'icon',
    ),
    text('今日の日付', undefined, today, 'きょう', 'ひづけ', '日付', 'kyou', 'today', 'date'),
  ];
}

const today = () =>
  new Date().toLocaleDateString('ja-JP', { year: 'numeric', month: 'long', day: 'numeric' });

function find(typed: string, commands: readonly Command[]): Command[] {
  // 「いんy」のように、ローマ字を打っている途中の子音は除いて探す。
  const key = fold(typed).replace(/(?<=[ぁ-ん])[a-z]+$/, '');
  return commands.filter(
    ({ name, words }) =>
      fold(name).includes(key) || words.some((word) => fold(word).startsWith(key)),
  );
}

const fold = (text: string) => text.normalize('NFKC').toLowerCase();
