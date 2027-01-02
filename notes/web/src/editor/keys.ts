import { imagesIn } from '@brainoid/drive-web/shrink.ts';
import {
  $caret,
  $copyAsMarkdown,
  $insertMarkdown,
  $isAcrossCells,
  $moveLines,
  $onBackspace,
  $onDelete,
  $onEnter,
  $onSpace,
  $onTab,
  $readFactLine,
  $removeSelection,
  $toggleDone,
  $toggleSelectedFormat,
  $turnIntoImage,
  FORMATS,
  type Format,
  iconLink,
  imageSource,
} from '@brainoid/notes-document';
import { DRAG_DROP_PASTE } from '@lexical/rich-text';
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
  DELETE_LINE_COMMAND,
  DELETE_WORD_COMMAND,
  DRAGSTART_COMMAND,
  DROP_COMMAND,
  type ElementNode,
  FORMAT_TEXT_COMMAND,
  INSERT_LINE_BREAK_COMMAND,
  INSERT_PARAGRAPH_COMMAND,
  KEY_ARROW_DOWN_COMMAND,
  KEY_ARROW_UP_COMMAND,
  KEY_BACKSPACE_COMMAND,
  KEY_DELETE_COMMAND,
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
  REMOVE_TEXT_COMMAND,
  UNDO_COMMAND,
} from 'lexical';
import type { AskedLine } from './ask-watch.ts';
import { readPastedTable } from './pasted-table.ts';
import { $deleteInCell, $moveInColumn } from './table-keys.ts';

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
  /** 画像のファイルを貼ったか、落とした。画像を預からないサーバーでは、ファイルを無視する。 */
  onImages: ((files: File[]) => void) | undefined;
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
    // 記号を、表やコードに変えるとき。元に戻すと、まず打った記号が見える。
    if (/^(?:`{3}|~{3}|-{3}|\|)/.test($caret()?.line.getTextContent() ?? '')) separate();
    return $onEnter();
  };
  /** 行の終わりで改行したときだけ移す。 */
  const $takeFact = () => {
    const caret = $caret();
    if (!caret || caret.offset < caret.line.getTextContentSize()) return false;
    if (!$readFactLine(caret.line)) return false;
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
  /** 画像のファイルなら、入れてtrueを返す。 */
  const $takeImages = (data: DataTransfer): boolean => {
    const { onImages } = options;
    const images = onImages ? imagesIn(data) : [];
    const names = images.map(({ name }) => name);
    const texts = data
      .getData('text/plain')
      .split(/[\r\n]+/)
      .filter(Boolean);
    // Excelの表やWordの文章を写すと、同じものの画像も付いてくる。文字があれば、文字を使う。
    // Macのファイルの一覧で写したときだけは、文字はファイルの名前になっている。
    if (!images.length || !texts.every((text) => names.includes(text))) return false;
    $onUpdate(() => onImages?.(images));
    return true;
  };
  /** 表をまたいで選んだ文字は、いつもの消し方では、セルどうしがつながってしまう。 */
  const $removeAcross = () => {
    if (!$isAcrossCells()) return false;
    separate();
    $removeSelection();
    return true;
  };
  const $delete = (isBackward: boolean) => (isBackward ? $onBackspace() : $onDelete());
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
      if (typeof input === 'string' || !input.dataTransfer) {
        $removeAcross();
        return false;
      }
      if ($takeImages(input.dataTransfer)) return true;
      // ブラウザのメニューからの貼り付けや、つづりの修正。
      $paste(input.dataTransfer.getData('text/plain') || (input.data ?? ''));
      return true;
    }),

    on(KEY_ENTER_COMMAND, (event) => {
      if (event && (event.ctrlKey || event.metaKey)) {
        if (options.openLink(false)) return true;
        separate();
        return $toggleDone();
      }
      event?.preventDefault();
      return $enter(event?.shiftKey);
    }),
    on(INSERT_PARAGRAPH_COMMAND, () => $enter()),
    on(INSERT_LINE_BREAK_COMMAND, $onEnter),
    key(KEY_BACKSPACE_COMMAND, (event) => plain(event) && $onBackspace()),
    key(KEY_DELETE_COMMAND, (event) => plain(event) && $onDelete()),
    on(DELETE_CHARACTER_COMMAND, $delete),
    on(
      DELETE_WORD_COMMAND,
      (isBackward) => $delete(isBackward) || $deleteInCell(isBackward, 'word'),
    ),
    on(
      DELETE_LINE_COMMAND,
      (isBackward) => $delete(isBackward) || $deleteInCell(isBackward, 'lineboundary'),
    ),
    on(REMOVE_TEXT_COMMAND, $removeAcross),
    key(KEY_TAB_COMMAND, (event) => plain(event) && $onTab(event.shiftKey)),
    // Tabは字下げに使うので、キーボードだけで本文から出る道を残す。
    key(KEY_ESCAPE_COMMAND, () => {
      editor.blur();
      return true;
    }),
    key(KEY_ARROW_UP_COMMAND, move('up')),
    key(KEY_ARROW_DOWN_COMMAND, move('down')),
    key(KEY_ARROW_UP_COMMAND, (event) => plain(event) && !event.shiftKey && $moveInColumn(-1)),
    key(KEY_ARROW_DOWN_COMMAND, (event) => plain(event) && !event.shiftKey && $moveInColumn(1)),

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
      separate();
      $removeSelection();
      return true;
    }),
    on(PASTE_COMMAND, (event) => {
      const data = 'clipboardData' in event ? event.clipboardData : null;
      if (!data) return false;
      event.preventDefault();
      if ($takeImages(data)) return true;
      const text = readPastedTable(data) ?? data.getData('text/plain');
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
      // ファイルなら、落とした場所にカーソルを置いたうえで、DRAG_DROP_PASTEが届く。
      if (event.dataTransfer?.files.length) return false;
      event.preventDefault();
      return true;
    }),
    on(DRAG_DROP_PASTE, (files) => {
      $onUpdate(() => options.onImages?.(files));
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
