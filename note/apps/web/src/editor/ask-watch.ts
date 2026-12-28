import { $caretLine, $isQuestionIcon, $questionAtCaret, ReferenceNode } from '@brainoid/document';
import {
  $getNodeByKey,
  COLLABORATION_TAG,
  HISTORIC_TAG,
  type LexicalEditor,
  mergeRegister,
  type NodeKey,
  PASTE_TAG,
} from 'lexical';

/**
 * この画面で置いたばかりの、AIのアイコンを見張る。
 *
 * Enterで聞くのは、いま自分が置いたアイコンの行だけにする。前からある行や、写してきた行で
 * Enterを押したときに、頼んでいない返事が来て、費用がかかるのを防ぐ。
 */
export class AskWatch {
  private readonly editor: LexicalEditor;
  private readonly fresh = new Set<NodeKey>();
  /** ほかから来たか、もう聞いたアイコン。直しても、置いたばかりとはみなさない。 */
  private readonly settled = new Set<NodeKey>();
  private hinted: HTMLElement | null = null;
  readonly dispose: () => void;

  constructor(editor: LexicalEditor, root: HTMLElement) {
    this.editor = editor;
    this.dispose = mergeRegister(
      editor.registerMutationListener(ReferenceNode, (changes, { updateTags }) => {
        const isOwn = ![COLLABORATION_TAG, HISTORIC_TAG, PASTE_TAG].some((tag) =>
          updateTags.has(tag),
        );
        for (const [key, change] of changes) {
          if (change === 'destroyed') {
            this.fresh.delete(key);
            this.settled.delete(key);
          } else if (!isOwn) {
            if (!this.fresh.has(key)) this.settled.add(key);
          } else if (!this.settled.has(key)) this.check(key);
        }
      }),
      editor.registerUpdateListener(() => this.hint(root)),
    );
  }

  private check(key: NodeKey): void {
    const isQuestion = this.editor.read('latest', () => $isQuestionIcon($getNodeByKey(key)));
    if (isQuestion) this.fresh.add(key);
    else this.fresh.delete(key);
  }

  /** Enterを押した行が、置いたばかりの質問なら、その印を返す。2度は返さない。 */
  $take(): string | null {
    const icon = $questionAtCaret();
    if (!icon || !this.fresh.delete(icon.getKey())) return null;
    this.settled.add(icon.getKey());
    return icon.getRefId();
  }

  /** 書いている行にだけ、次に何をすればよいかを、行の終わりに薄く出す。 */
  private hint(root: HTMLElement): void {
    const hasFocus = root.ownerDocument.activeElement === root;
    const key =
      hasFocus && this.fresh.size
        ? this.editor.getEditorState().read(() => {
            const line = $caretLine();
            const icon = line?.getChildren().find($isQuestionIcon);
            return line && icon && this.fresh.has(icon.getKey()) ? line.getKey() : null;
          })
        : null;
    const element = key ? this.editor.getElementByKey(key) : null;
    if (element === this.hinted) return;
    this.hinted?.classList.remove('asking');
    element?.classList.add('asking');
    this.hinted = element;
  }
}
