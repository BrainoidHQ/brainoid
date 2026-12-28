import {
  $commandBeingTyped,
  $linkBeingTyped,
  $readAgent,
  type AgentPage,
  documentNodes,
  type LinkBeingTyped,
  registerReferences,
  SCHEMA_VERSION,
} from '@brainoid/document';
import { registerRichText } from '@lexical/rich-text';
import { createYBinding, type createYDoc, type YCollabBinding, type YStatus } from '@lexical/y';
import {
  $createParagraphNode,
  $getRoot,
  COLLABORATION_TAG,
  createEditor,
  HISTORIC_TAG,
  type LexicalEditor,
  mergeRegister,
  PASTE_TAG,
} from 'lexical';
import { AskWatch } from './ask-watch.ts';
import { watchComposition } from './composition.ts';
import { registerConversions } from './conversions.ts';
import { registerKeys } from './keys.ts';
import { ReferenceView } from './reference-view.ts';
import { registerRelationMarks } from './relation-marks.ts';
import { RepeatWatch } from './repeat-watch.ts';

/** 書きかけのリンクと、その場所。 */
export interface OpenLink extends LinkBeingTyped {
  left: number;
  top: number;
}

/** 「/」のあとに書いた文字と、その場所。 */
export interface OpenCommand {
  typed: string;
  left: number;
  top: number;
}

interface PageEditorOptions {
  root: HTMLElement;
  doc: ReturnType<typeof createYDoc>;
  slug: string;
  iconName: () => string;
  navigate(path: string): void;
  findExisting(titles: string[]): Promise<string[]>;
  /** AIに聞けるか。falseなら、AIのアイコンも、ただのアイコンとして扱う。 */
  canAsk: boolean;
  onAsk(question: string): void;
  /** 本文に、AIのアイコンが出てきた。 */
  onAiUsed(): void;
  /** AIのアイコンを押した。 */
  onAiIcon(refId: string, element: HTMLElement): void;
  /** 本文がエージェントの指示になった、変わった、指示でなくなった。 */
  onAgent(agent: AgentPage | null): void;
  onStatus(status: YStatus): void;
  onCursor(cursor: unknown): void;
  onLink(link: OpenLink | null): void;
  onCommand(command: OpenCommand | null): void;
  /** 2人が同時に動かして、この文字の行が2つになった。片付いたらnull。 */
  onRepeated(text: string | null): void;
}

export interface PageEditor {
  editor: LexicalEditor;
  collab: YCollabBinding;
  references: ReferenceView;
  repeats: RepeatWatch;
  dispose(): void;
}

/** 1ページ分の編集画面を組み立てる。同期とのつなぎ込みは、呼ぶ側が行う。 */
export function createPageEditor(options: PageEditorOptions): PageEditor {
  const { root, doc } = options;
  const editor = createEditor({
    namespace: 'brainoid-note',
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
  // 新しいページは、空の1行から始まる。誰が開いても同じなので、同時に開いても1行になる。
  editor.update(() => $getRoot().append($createParagraphNode()), { discrete: true });
  editor.setRootElement(root);
  const stopFollowing = editor.registerEditableListener((editable) => {
    root.contentEditable = String(editable);
  });

  const collab = createYBinding(editor, {
    doc,
    schemaVersion: SCHEMA_VERSION,
    synced: false,
    onStatus: options.onStatus,
  });
  const references = new ReferenceView(editor, root, options);
  const stopConverting = registerConversions(editor, collab);
  const repeats = new RepeatWatch(editor, options.onRepeated);
  const asks = options.canAsk ? new AskWatch(editor, root) : null;
  const stopReading = options.canAsk ? watchAgent(editor, options.onAgent) : () => {};

  let isCommandOpen = false;
  const remove = mergeRegister(
    registerReferences(editor),
    registerRichText(editor),
    registerKeys(editor, {
      collab,
      iconName: options.iconName,
      openLink: (newTab) => references.openAtCaret(newTab),
      onCrossed: (text) => repeats.expect(text),
      $takeQuestion: () => asks?.$take() ?? null,
      onAsk: options.onAsk,
    }),
    registerRelationMarks(editor),
    watchComposition(editor, root),
    editor.registerUpdateListener(({ editorState, dirtyLeaves, tags }) => {
      const hasFocus = root.ownerDocument.activeElement === root;
      options.onCursor(hasFocus ? collab.getCursor() : null);
      const typed = hasFocus ? editorState.read($linkBeingTyped) : null;
      options.onLink(typed && { ...typed, ...caretPosition(root) });

      // 自分が打ったときにだけ開く。前からある「/」にカーソルを置いても、じゃまをしない。
      const isOwnTyping =
        dirtyLeaves.size > 0 &&
        ![COLLABORATION_TAG, HISTORIC_TAG, PASTE_TAG].some((tag) => tags.has(tag));
      const command =
        hasFocus && (isCommandOpen || isOwnTyping) ? editorState.read($commandBeingTyped) : null;
      isCommandOpen = command !== null;
      options.onCommand(command === null ? null : { typed: command, ...caretPosition(root) });
    }),
  );

  return {
    editor,
    collab,
    references,
    repeats,
    dispose() {
      remove();
      stopFollowing();
      stopConverting();
      references.dispose();
      repeats.dispose();
      asks?.dispose();
      stopReading();
      collab.dispose();
      editor.setRootElement(null);
    },
  };
}

const AGENT_DELAY_MS = 300;

/** 書く手が止まるたびに、エージェントの指示かどうかを見る。打つたびに見ると、長いページで重くなる。 */
function watchAgent(editor: LexicalEditor, onAgent: PageEditorOptions['onAgent']): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let shown = '';
  const stop = editor.registerUpdateListener(({ dirtyElements, dirtyLeaves }) => {
    if (!dirtyElements.size && !dirtyLeaves.size) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const agent = editor.getEditorState().read($readAgent);
      const next = JSON.stringify(agent);
      if (next === shown) return;
      shown = next;
      onAgent(agent);
    }, AGENT_DELAY_MS);
  });
  return () => {
    stop();
    clearTimeout(timer);
  };
}

function caretPosition(root: HTMLElement): { left: number; top: number } {
  const base = root.getBoundingClientRect();
  const selection = root.ownerDocument.getSelection();
  const rect = selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : base;
  return { left: rect.left - base.left, top: rect.bottom - base.top };
}
