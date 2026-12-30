import { AI_NAME } from '@brainoid/contract';
import { $setLineStyle, $takeCommand, iconLink, type LineStyle, mention } from '@brainoid/document';
import { $getSelection, $isRangeSelection, $onUpdate, type LexicalEditor } from 'lexical';
import { useCallback } from 'react';
import { type Choice, ChoiceList } from './choice-list.tsx';
import type { OpenTyping } from './note-editor.ts';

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
  return (
    <ChoiceList
      editor={editor}
      label="入れるもの"
      choices={find(command.typed, listCommands(username, canAsk, onImage))}
      typed={command.typed}
      left={command.left}
      top={command.top}
      $pick={$pick}
      onClose={onClose}
    />
  );
}

function listCommands(username: string, canAsk: boolean, onImage: () => void): Command[] {
  const line = (name: string, style: LineStyle, hint: string | undefined, ...words: string[]) => ({
    name,
    hint,
    words,
    $run: () => $setLineStyle(style),
  });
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
    line('箇条書き', 'bullet', '- と空白', 'かじょうがき', 'kajougaki', 'リスト', 'list', 'bullet'),
    line('引用', 'quote', '> と空白', 'いんよう', 'inyou', 'quote'),
    line('大見出し', 'heading1', '# と空白', 'おおみだし', 'みだし', 'midashi', 'heading', 'h1'),
    line('中見出し', 'heading2', '## と空白', 'ちゅうみだし', 'みだし', 'midashi', 'heading', 'h2'),
    line('小見出し', 'heading3', '### と空白', 'こみだし', 'みだし', 'midashi', 'heading', 'h3'),
    line('コードブロック', 'code', '``` とEnter', 'こーど', 'code'),
    line('ふつうの行', 'text', undefined, 'ふつう', 'futsuu', 'text'),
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
