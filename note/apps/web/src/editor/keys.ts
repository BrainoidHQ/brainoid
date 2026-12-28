import {
  $caret,
  $copyAsMarkdown,
  $insertMarkdown,
  $moveLines,
  $onBackspace,
  $onEnter,
  $onSpace,
  $onTab,
  $readLine,
  $toggleSelectedFormat,
  $turnIntoImage,
  FORMATS,
  type Format,
  iconLink,
  imageSource,
  readFactLine,
} from '@brainoid/document';
import type { YCollabBinding } from '@lexical/y';
import {
  $addUpdateTag,
  $getSelection,
  $isRangeSelection,
  $onUpdate,
  COMMAND_PRIORITY_LOW,
  CONTROLLED_TEXT_INSERTION_COMMAND,
  COPY_COMMAND,
  CUT_COMMAND,
  DELETE_CHARACTER_COMMAND,
  DRAGSTART_COMMAND,
  DROP_COMMAND,
  type ElementNode,
  FORMAT_TEXT_COMMAND,
  INSERT_LINE_BREAK_COMMAND,
  INSERT_PARAGRAPH_COMMAND,
  KEY_ARROW_DOWN_COMMAND,
  KEY_ARROW_UP_COMMAND,
  KEY_BACKSPACE_COMMAND,
  KEY_DOWN_COMMAND,
  KEY_ENTER_COMMAND,
  KEY_ESCAPE_COMMAND,
  KEY_SPACE_COMMAND,
  KEY_TAB_COMMAND,
  type LexicalCommand,
  type LexicalEditor,
  mergeRegister,
  PASTE_COMMAND,
  PASTE_TAG,
  REDO_COMMAND,
  UNDO_COMMAND,
} from 'lexical';

import type { AskedLine } from './ask-watch.ts';

interface KeyOptions {
  collab: YCollabBinding;
  /** Ctrl+iで入れるアイコンの、自分のユーザー名。 */
  username: () => string;
  /** カーソルのあるリンクを開く。 */
  openLink: (newTab: boolean) => boolean;
  /** 行を動かして、この文字の行をまたいだ。 */
  onCrossed: (text: string) => void;
  /** Enterを押した行が、メンションで頼む行なら、その行。 */
  $takeRequest: () => AskedLine | null;
  onAsk: (request: AskedLine) => void;
  /** 「著者:: 〇〇」の行なら、タイトルの下の欄に移す。 */
  $takeFact: (line: ElementNode) => boolean;
}

/** 打つ、消す、動かす、写す。ここにない操作は、Lexicalのいつもの動きに任せる。 */
export function registerKeys(editor: LexicalEditor, options: KeyOptions): () => void {
  const on = <T>(command: LexicalCommand<T>, handle: (payload: T) => boolean) =>
    editor.registerCommand(command, handle, COMMAND_PRIORITY_LOW);
  /** 処理したときだけ、ブラウザのいつもの動きを止める。 */
  const key = (command: LexicalCommand<KeyboardEvent>, handle: (event: KeyboardEvent) => boolean) =>
    on(command, (event) => {
      if (!handle(event)) return false;
      event.preventDefault();
      return true;
    });

  /** Shiftを押しながらなら、欄にも移さず、頼みもせず、ただの文章として残せる。 */
  const $enter = (isLineKept = false) => {
    const request = options.$takeRequest();
    // 頼む行も含めて送り終えてから頼むので、この編集が済んだあとに知らせる。
    if (request && !isLineKept) $onUpdate(() => options.onAsk(request));
    else if (!isLineKept && $takeFact()) return true;
    return $onEnter();
  };
  /** 行の終わりで改行したときだけ移す。 */
  const $takeFact = () => {
    const caret = $caret();
    if (!caret || caret.offset < caret.line.getTextContentSize()) return false;
    if (!readFactLine($readLine(caret.line))) return false;
    separate();
    return options.$takeFact(caret.line);
  };
  /** 貼る、切り取る、書式を変える、行を動かすは、直前に打った文字とは別に、1つずつ元に戻せるようにする。 */
  const separate = () => options.collab.binding.undoManager?.stopCapturing();
  const move = (direction: 'up' | 'down') => (event: KeyboardEvent) => {
    if (!event.altKey) return false;
    separate();
    const crossed = $moveLines(direction);
    if (crossed) options.onCrossed(crossed);
    return crossed !== null;
  };
  /** 画像のURLは、画像にする。元に戻すと、まず画像だけが戻り、貼ったURLがリンクとして残る。 */
  const $paste = (text: string) => {
    $addUpdateTag(PASTE_TAG);
    const url = text.trim();
    if (!imageSource(url)) {
      $insertMarkdown(text);
      return;
    }
    $insertMarkdown(url);
    $onUpdate(() => {
      separate();
      editor.update(
        () => {
          $addUpdateTag(PASTE_TAG);
          $turnIntoImage(url);
        },
        { discrete: true },
      );
    });
  };
  const plain = (event: KeyboardEvent) => !event.ctrlKey && !event.metaKey && !event.altKey;

  return mergeRegister(
    key(KEY_DOWN_COMMAND, (event) => {
      const isIcon = event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
      if (!isIcon || event.key.toLowerCase() !== 'i') return false;
      const selection = $getSelection();
      if ($isRangeSelection(selection)) selection.insertText(`${iconLink(options.username())} `);
      return true;
    }),
    key(KEY_SPACE_COMMAND, (event) => plain(event) && $onSpace()),
    on(CONTROLLED_TEXT_INSERTION_COMMAND, (input) => {
      if (typeof input === 'string' || !input.dataTransfer) return false;
      // ブラウザのメニューからの貼り付けや、つづりの修正。
      $paste(input.dataTransfer.getData('text/plain') || (input.data ?? ''));
      return true;
    }),

    on(KEY_ENTER_COMMAND, (event) => {
      if (event && (event.ctrlKey || event.metaKey)) return options.openLink(false);
      event?.preventDefault();
      return $enter(event?.shiftKey);
    }),
    on(INSERT_PARAGRAPH_COMMAND, () => $enter()),
    on(INSERT_LINE_BREAK_COMMAND, $onEnter),
    key(KEY_BACKSPACE_COMMAND, (event) => plain(event) && $onBackspace()),
    on(DELETE_CHARACTER_COMMAND, (isBackward) => isBackward && $onBackspace()),
    key(KEY_TAB_COMMAND, (event) => plain(event) && $onTab(event.shiftKey)),
    // Tabは字下げに使うので、キーボードだけで本文から出る道を残す。
    key(KEY_ESCAPE_COMMAND, () => {
      editor.blur();
      return true;
    }),
    key(KEY_ARROW_UP_COMMAND, move('up')),
    key(KEY_ARROW_DOWN_COMMAND, move('down')),

    on(FORMAT_TEXT_COMMAND, (format) => {
      // Markdownで表せない書式は、持たない。
      if (!isFormat(format)) return true;
      // 何も選んでいなければ、次に打つ文字の書式を変える。いつもの動きに任せる。
      if ($caret()) return false;
      separate();
      $toggleSelectedFormat(format);
      return true;
    }),
    on(UNDO_COMMAND, () => options.collab.history?.undo() ?? true),
    on(REDO_COMMAND, () => options.collab.history?.redo() ?? true),

    on(COPY_COMMAND, (event) => $copy(event)),
    on(CUT_COMMAND, (event) => {
      if (!$copy(event)) return false;
      const selection = $getSelection();
      separate();
      if ($isRangeSelection(selection)) selection.removeText();
      return true;
    }),
    on(PASTE_COMMAND, (event) => {
      const data = 'clipboardData' in event ? event.clipboardData : null;
      if (!data) return false;
      event.preventDefault();
      const text = data.getData('text/plain');
      separate();
      if (text) $paste(text);
      return true;
    }),
    // つかんで動かすと、ほかの人の入力と重なったときに文字が迷子になる。
    on(DRAGSTART_COMMAND, (event) => {
      event.preventDefault();
      return true;
    }),
    on(DROP_COMMAND, (event) => {
      event.preventDefault();
      return true;
    }),
  );
}

const isFormat = (format: string): format is Format =>
  (FORMATS as readonly string[]).includes(format);

function $copy(event: ClipboardEvent | KeyboardEvent | null): boolean {
  const data = event && 'clipboardData' in event ? event.clipboardData : null;
  if (!event || !data || $caret()) return false;
  const markdown = $copyAsMarkdown();
  if (markdown === null) return false;
  event.preventDefault();
  data.setData('text/plain', markdown);
  return true;
}
