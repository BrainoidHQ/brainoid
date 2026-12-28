import {
  $addresseeOf,
  $caretLine,
  $readLine,
  $requestAtCaret,
  $requestIn,
  type Addressee,
  type ReferenceNode,
  readFactLine,
} from '@brainoid/document';
import {
  $getNodeByKey,
  COLLABORATION_TAG,
  type ElementNode,
  HISTORIC_TAG,
  type LexicalEditor,
  mergeRegister,
  type NodeKey,
  PASTE_TAG,
} from 'lexical';
import { watchReferences } from './watch-references.ts';

/** メンションで頼んだ行と、その相手。 */
export interface AskedLine extends Addressee {
  /** 行にあるメンションの印。 */
  question: string;
}

/** 自分がいま打った文字ではない変更。 */
const NOT_OWN = [COLLABORATION_TAG, HISTORIC_TAG, PASTE_TAG];

/**
 * この画面で書いたばかりの、AIやエージェントへのメンションを見張る。
 *
 * Enterで頼むのは、いま自分がメンションを書いた行だけにする。前からある行や、写してきた行で
 * Enterを押したときに、頼んでいない返事が来て、費用がかかるのを防ぐ。
 */
export class AskWatch {
  private readonly editor: LexicalEditor;
  private readonly isReady: (to: Addressee) => boolean;
  private readonly fresh = new Set<NodeKey>();
  /** ほかから来たか、もう頼んだメンション。直しても、書いたばかりとはみなさない。 */
  private readonly settled = new Set<NodeKey>();
  private hinted: HTMLElement | null = null;
  readonly dispose: () => void;

  constructor(editor: LexicalEditor, root: HTMLElement, isReady: (to: Addressee) => boolean) {
    this.editor = editor;
    this.isReady = isReady;
    this.dispose = mergeRegister(
      watchReferences(editor, (key, change, tags) => {
        if (change === 'destroyed') {
          this.fresh.delete(key);
          this.settled.delete(key);
        } else if (NOT_OWN.some((tag) => tags.has(tag))) {
          if (!this.fresh.has(key)) this.settled.add(key);
        } else if (!this.settled.has(key)) this.check(key);
      }),
      editor.registerUpdateListener(() => this.hint(root)),
    );
  }

  private check(key: NodeKey): void {
    const isRequest = this.editor.read('latest', () => $addresseeOf($getNodeByKey(key)) !== null);
    if (isRequest) this.fresh.add(key);
    else this.fresh.delete(key);
  }

  private readonly isFresh = (to: Addressee, node: ReferenceNode) =>
    this.fresh.has(node.getKey()) && this.isReady(to);

  /** Enterを押した行が、頼むために書いたばかりの行なら返す。2度は返さない。 */
  $take(): AskedLine | null {
    const line = $caretLine();
    const node = line && !$isFactLine(line) ? $requestAtCaret(this.isFresh) : null;
    const to = $addresseeOf(node);
    if (!line || !node || !to) return null;
    // 1行に何人いても、頼むのは1回だけ。
    for (const key of line.getChildrenKeys()) if (this.fresh.delete(key)) this.settled.add(key);
    return { ...to, question: node.getRefId() };
  }

  /** 書いている行にだけ、次に何をすればよいかを、行の終わりに薄く出す。 */
  private hint(root: HTMLElement): void {
    const hasFocus = root.ownerDocument.activeElement === root;
    const key =
      hasFocus && this.fresh.size
        ? this.editor.getEditorState().read(() => {
            const line = $caretLine();
            const isAsking = line && !$isFactLine(line) && $requestIn(line, this.isFresh);
            return isAsking ? line.getKey() : null;
          })
        : null;
    const element = key ? this.editor.getElementByKey(key) : null;
    if (element === this.hinted) return;
    this.hinted?.classList.remove('asking');
    element?.classList.add('asking');
    this.hinted = element;
  }
}

/** 「担当:: @[[調べもの係]]」のような行は、頼みごとではなく、欄に移す行。 */
const $isFactLine = (line: ElementNode) => readFactLine($readLine(line)) !== null;
