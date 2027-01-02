import { dayLabel, dayTitle, namedDays } from '@brainoid/notes-contract';
import {
  $cellPlace,
  $insertDivider,
  $insertTable,
  $setLineStyle,
  $takeCommand,
  iconLink,
  type LineStyle,
  mention,
  noteLink,
} from '@brainoid/notes-document';
import { AI_NAME } from '@brainoid/shared-contract';
import { $getSelection, $isRangeSelection, $onUpdate, type LexicalEditor } from 'lexical';
import { useCallback } from 'react';
import { canAddImages } from '../images/available.ts';
import { useToday } from '../parts/today.ts';
import { type Choice, ChoiceList } from './choice-list.tsx';
import type { OpenTyping } from './note-editor.ts';
import { TABLE_COMMANDS } from './table-commands.ts';

interface CommandMenuProps {
  editor: LexicalEditor;
  command: OpenTyping;
  username: string;
  canAsk: boolean;
  /** 「録音」を選んだ。なければ、メニューに出さない。 */
  onRecord: (() => void) | undefined;
  /** 「画像」を選んだ。画像を選ぶか、URLを書く欄を開く。 */
  onImage: () => void;
  /** 「日付」を選んだ。日付を選ぶ欄を開く。 */
  onDay: () => void;
  onClose: () => void;
}

interface Command extends Choice {
  /** 名前のほかに、この言葉で始まっても見つかる。 */
  words: readonly string[];
  /** 探したときだけ出す。何も打っていないメニューを、長くしない。 */
  isHidden?: boolean;
  $run: () => void;
}

/** 「/」で開くメニュー。右側に記号も出して、慣れたらメニューなしで書けるようにする。 */
export function CommandMenu(props: CommandMenuProps) {
  const { editor, command, onClose } = props;
  const $pick = useCallback(({ $run }: Command) => {
    if ($takeCommand()) $run();
  }, []);
  const isInTable = editor.getEditorState().read(() => $cellPlace() !== null);
  const inline = listInline(props, useToday());
  return (
    <ChoiceList
      editor={editor}
      label="挿入するもの"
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
  line(
    '箇条書き',
    'bullet',
    '- とスペース',
    'かじょうがき',
    'kajougaki',
    'リスト',
    'list',
    'bullet',
  ),
  line(
    '番号付きリスト',
    'number',
    '1. とスペース',
    'ばんごう',
    'bangou',
    'リスト',
    'list',
    'number',
  ),
  line(
    'チェックリスト',
    'task',
    '[] とスペース',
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
  line('引用', 'quote', '> とスペース', 'いんよう', 'inyou', 'quote'),
  line('大見出し', 'heading1', '# とスペース', 'おおみだし', 'みだし', 'midashi', 'heading', 'h1'),
  line(
    '中見出し',
    'heading2',
    '## とスペース',
    'ちゅうみだし',
    'みだし',
    'midashi',
    'heading',
    'h2',
  ),
  line('小見出し', 'heading3', '### とスペース', 'こみだし', 'みだし', 'midashi', 'heading', 'h3'),
  line('コードブロック', 'code', '``` とEnter', 'こーど', 'code'),
  {
    name: '区切り線',
    hint: '--- とEnter',
    words: ['くぎりせん', 'kugirisen', 'せん', '線', 'divider', 'line', 'hr'],
    $run: $insertDivider,
  },
  line('通常の行', 'text', undefined, 'ふつう', 'futsuu', 'text'),
];

/** 文字の途中にも入れられるもの。 */
function listInline(
  { username, canAsk, onRecord, onImage, onDay }: CommandMenuProps,
  today: string,
): Command[] {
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
      hint: canAddImages() ? '写真やURL' : 'URLを貼り付け',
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
    ...(onRecord
      ? [
          {
            name: '録音から議事録',
            hint: '音声ファイル',
            words: ['ろくおん', 'rokuon', 'ぎじろく', 'gijiroku', 'おんせい', '音声', 'audio'],
            $run: () => $onUpdate(onRecord),
          },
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
    {
      name: '日付',
      hint: '今日、明日など',
      words: ['ひづけ', 'hiduke', 'hizuke', 'カレンダー', 'かれんだー', 'date', 'calendar'],
      $run: () => $onUpdate(onDay),
    },
    ...namedDays(today).map(({ name, words, day }) => ({
      ...text(name, dayLabel(day), () => noteLink(dayTitle(day)), ...words),
      isHidden: true,
    })),
  ];
}

function find(typed: string, commands: readonly Command[]): Command[] {
  // 「いんy」のように、ローマ字を打っている途中の子音は除いて探す。
  const key = fold(typed).replace(/(?<=[ぁ-ん])[a-z]+$/, '');
  return commands.filter(({ name, words, isHidden }) =>
    key ? fold(name).includes(key) || words.some((word) => fold(word).startsWith(key)) : !isHidden,
  );
}

const fold = (text: string) => text.normalize('NFKC').toLowerCase();
