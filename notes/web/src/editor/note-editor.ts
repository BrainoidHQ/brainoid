import { DOCUMENT_FORMAT } from '@brainoid/notes-contract';
import {
  $commandBeingTyped,
  $linkBeingTyped,
  $mentionBeingTyped,
  $takeFactLine,
  documentNodes,
  FACTS_ORIGIN,
  FactsStore,
  type LinkBeingTyped,
  registerReferences,
  registerTables,
} from '@brainoid/notes-document';
import { registerRichText } from '@lexical/rich-text';
import { createYBinding, type createYDoc, type YCollabBinding, type YStatus } from '@lexical/y';
import {
  $createParagraphNode,
  $getRoot,
  $onUpdate,
  COLLABORATION_TAG,
  createEditor,
  HISTORIC_TAG,
  type LexicalEditor,
  mergeRegister,
  PASTE_TAG,
} from 'lexical';
import { type AskedLine, AskWatch } from './ask-watch.ts';
import { registerCodeColors } from './code-colors.ts';
import { watchComposition } from './composition.ts';
import { registerConversions } from './conversions.ts';
import { registerKeys } from './keys.ts';
import { registerLineMarks } from './line-marks.ts';
import { ReferenceView } from './reference-view.ts';
import { registerRelationMarks } from './relation-marks.ts';
import { RepeatWatch } from './repeat-watch.ts';
import { registerTasks } from './tasks.ts';
import { registerWideTables } from './wide-tables.ts';

/** 書きかけのリンクと、その場所。 */
export interface OpenLink extends LinkBeingTyped {
  left: number;
  top: number;
}

/** 「/」や「@」のあとに書いた文字と、その場所。 */
export interface OpenTyping {
  typed: string;
  left: number;
  top: number;
}

interface NoteEditorOptions {
  root: HTMLElement;
  doc: ReturnType<typeof createYDoc>;
  slug: string;
  username: () => string;
  navigate(path: string): void;
  findExisting(titles: string[]): Promise<string[]>;
  /** AIやエージェントに頼めるか。 */
  canAsk: boolean;
  /** この名前の、エージェントのノートがあるか。 */
  isAgent(title: string): boolean;
  onAsk(request: AskedLine): void;
  /** 画像のファイルを貼ったか、落とした。 */
  onImages: ((files: File[]) => void) | undefined;
  /** 本文に、AIの返事か、頼んだ行が出てきた。 */
  onAiUsed(): void;
  /** AIの返事のアイコンを押した。 */
  onReply(replyId: string, element: HTMLElement): void;
  onStatus(status: YStatus): void;
  onCursor(cursor: unknown): void;
  onLink(link: OpenLink | null): void;
  onCommand(command: OpenTyping | null): void;
  onMention(mention: OpenTyping | null): void;
  /** 本文の「著者:: 〇〇」の行を、この名前の欄に移した。 */
  onFactTaken(name: string): void;
  /** 2人が同時に動かして、この文字の行が2つになった。片付いたらnull。 */
  onRepeated(text: string | null): void;
}

export interface NoteEditor {
  editor: LexicalEditor;
  collab: YCollabBinding;
  /** タイトルの下の、型とプロパティ。 */
  facts: FactsStore;
  references: ReferenceView;
  repeats: RepeatWatch;
  dispose(): void;
}

/** 1つのノート分の編集画面を組み立てる。同期とのつなぎ込みは、呼ぶ側が行う。 */
export function createNoteEditor(options: NoteEditorOptions): NoteEditor {
  const { root, doc } = options;
  const editor = createEditor({
    namespace: 'brainoid-notes',
    nodes: [...documentNodes],
    theme: {
      indent: 'indented',
      text: {
        bold: 'bold',
        italic: 'italic',
        strikethrough: 'strikethrough',
        code: 'code',
      },
    },
    onError(error) {
      throw error;
    },
  });
  // 新しいノートは、空の1行から始まる。誰が開いても同じなので、同時に開いても1行になる。
  editor.update(() => $getRoot().append($createParagraphNode()), { discrete: true });
  editor.setRootElement(root);
  const stopFollowing = editor.registerEditableListener((editable) => {
    root.contentEditable = String(editable);
  });

  const collab = createYBinding(editor, {
    doc,
    schemaVersion: DOCUMENT_FORMAT,
    synced: false,
    onStatus: options.onStatus,
  });
  const facts = new FactsStore(doc);
  // 行を欄に移したときは、本文と欄を一緒に元に戻す。
  collab.binding.undoManager?.addToScope(facts.node);
  collab.binding.undoManager?.addTrackedOrigin(FACTS_ORIGIN);
  const references = new ReferenceView(editor, root, options);
  const stopConverting = registerConversions(
    editor,
    collab,
    (name) => options.isAgent(name) && !references.isPerson(name),
  );
  const repeats = new RepeatWatch(editor, options.onRepeated);
  const asks = options.canAsk
    ? new AskWatch(editor, root, ({ agent }) => agent === null || options.isAgent(agent))
    : null;

  /** 自分が打ったときにだけ開く。前からある「/」や「@」にカーソルを置いても、じゃまをしない。 */
  const watchTyping = ($read: () => string | null, onChange: (open: OpenTyping | null) => void) => {
    let isOpen = false;
    return editor.registerUpdateListener(({ editorState, dirtyLeaves, tags }) => {
      const isOwnTyping =
        dirtyLeaves.size > 0 &&
        ![COLLABORATION_TAG, HISTORIC_TAG, PASTE_TAG].some((tag) => tags.has(tag));
      const hasFocus = root.ownerDocument.activeElement === root;
      const typed = hasFocus && (isOpen || isOwnTyping) ? editorState.read($read) : null;
      isOpen = typed !== null;
      onChange(typed === null ? null : { typed, ...caretPosition(root) });
    });
  };
  const remove = mergeRegister(
    registerReferences(editor),
    registerTables(editor),
    registerRichText(editor),
    registerKeys(editor, {
      collab,
      username: options.username,
      openLink: (newTab) => references.openAtCaret(newTab),
      onCrossed: (text) => repeats.expect(text),
      $takeRequest: () => asks?.$take() ?? null,
      onAsk: options.onAsk,
      onImages: options.onImages,
      $takeFact: (line) => {
        const name = $takeFactLine(line, facts);
        if (name !== null) $onUpdate(() => options.onFactTaken(name));
        return name !== null;
      },
    }),
    registerRelationMarks(editor),
    registerLineMarks(editor),
    registerCodeColors(editor),
    registerTasks(editor, root, collab),
    registerWideTables(editor, root),
    watchComposition(editor, root),
    editor.registerUpdateListener(({ editorState }) => {
      const hasFocus = root.ownerDocument.activeElement === root;
      options.onCursor(hasFocus ? collab.getCursor() : null);
      const typed = hasFocus ? editorState.read($linkBeingTyped) : null;
      options.onLink(typed && { ...typed, ...caretPosition(root) });
    }),
    watchTyping($commandBeingTyped, options.onCommand),
    watchTyping($mentionBeingTyped, options.onMention),
  );

  return {
    editor,
    collab,
    facts,
    references,
    repeats,
    dispose() {
      remove();
      stopFollowing();
      stopConverting();
      references.dispose();
      repeats.dispose();
      asks?.dispose();
      collab.dispose();
      editor.setRootElement(null);
    },
  };
}

/** カーソルのすぐ下の場所。 */
export function caretPosition(root: HTMLElement): { left: number; top: number } {
  const base = root.getBoundingClientRect();
  const selection = root.ownerDocument.getSelection();
  const rect = selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : base;
  return { left: rect.left - base.left, top: rect.bottom - base.top };
}
