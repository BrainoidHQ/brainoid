import type { Peer } from '@brainoid/notes-document';
import type { YCollabBinding } from '@lexical/y';
import { getDOMTextNode, type LexicalEditor, type PointType } from 'lexical';

/** ほかの人のカーソル。本文の上に重ねた、押せない層に描く。 */
export class Carets {
  private readonly editor: LexicalEditor;
  private readonly collab: YCollabBinding;
  private readonly layer: HTMLElement;
  private peers: readonly Peer[] = [];
  private readonly drawn = new Map<string, HTMLElement>();
  private frame = 0;
  private readonly remove: () => void;
  private readonly resize = new ResizeObserver(() => this.redraw());
  private readonly onMove = () => this.redraw();

  constructor(editor: LexicalEditor, collab: YCollabBinding, layer: HTMLElement) {
    this.editor = editor;
    this.collab = collab;
    this.layer = layer;
    this.remove = editor.registerUpdateListener(() => this.redraw());
    this.resize.observe(layer);
    // 幅に収まらない表があると、本文が横に動く。上の画像が見えると、行が下がる。
    editor.getRootElement()?.addEventListener('scroll', this.onMove);
    editor.getRootElement()?.addEventListener('load', this.onMove, true);
  }

  show(peers: readonly Peer[]): void {
    this.peers = peers;
    this.redraw();
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.editor.getRootElement()?.removeEventListener('scroll', this.onMove);
    this.editor.getRootElement()?.removeEventListener('load', this.onMove, true);
    this.remove();
    this.layer.replaceChildren();
  }

  private redraw(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      const shown = this.peers.flatMap((peer) => this.tryDraw(peer) ?? []);
      for (const [id, caret] of this.drawn) {
        if (shown.includes(caret)) continue;
        caret.remove();
        this.drawn.delete(id);
      }
    });
  }

  /** 場所は、相手の画面が送ってきたそのままの値。読み取れない人だけを飛ばし、ほかの人は描く。 */
  private tryDraw(peer: Peer): HTMLElement | null {
    try {
      return this.draw(peer);
    } catch {
      return null;
    }
  }

  private draw(peer: Peer): HTMLElement | null {
    const cursor = peer.cursor as Parameters<typeof this.collab.binding.$resolveCursor>[0] | null;
    if (!cursor) return null;
    const rect = this.editor.getEditorState().read(
      () => {
        const points = this.collab.binding.$resolveCursor(cursor);
        return points && this.rectOf(points.focus);
      },
      { editor: this.editor },
    );
    if (!rect) return null;

    const base = this.layer.getBoundingClientRect();
    const caret = this.caretOf(peer);
    caret.style.left = `${rect.left - base.left}px`;
    caret.style.top = `${rect.top - base.top}px`;
    caret.style.height = `${rect.height}px`;
    return caret;
  }

  /** 名前は、その人が動いたときだけ、しばらく見せる。出したままだと、上の行が読めない。 */
  private caretOf(peer: Peer): HTMLElement {
    const document = this.layer.ownerDocument;
    let caret = this.drawn.get(peer.sessionId);
    if (!caret) {
      caret = document.createElement('span');
      caret.className = 'caret';
      caret.dataset.hue = String(hueOf(peer.user.id));
      this.drawn.set(peer.sessionId, caret);
      this.layer.append(caret);
    }
    const place = JSON.stringify(peer.cursor);
    if (caret.dataset.place !== place) {
      caret.dataset.place = place;
      const name = document.createElement('span');
      name.textContent = peer.user.name;
      caret.replaceChildren(name);
    }
    return caret;
  }

  private rectOf(point: PointType): DOMRect | null {
    const element = this.editor.getElementByKey(point.key);
    if (!element) return null;
    const text = point.type === 'text' ? getDOMTextNode(element) : null;
    if (!text) {
      const { left, top } = element.getBoundingClientRect();
      const padding = Number.parseFloat(getComputedStyle(element).paddingInlineStart) || 0;
      return new DOMRect(left + padding, top + 4, 0, 20);
    }
    const range = element.ownerDocument.createRange();
    range.setStart(text, Math.min(point.offset, text.length));
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    if (rect.height > 8) return rect;
    // 画面では隠している記号の中にいる。見える大きさで描く。
    return new DOMRect(rect.left, rect.top - 10, 0, 20);
  }
}

const HUES = 6;
/** 人ごとに決まった色。どの画面でも同じ色になる。 */
export function hueOf(userId: string): number {
  let sum = 0;
  for (const character of userId) sum = (sum * 31 + character.charCodeAt(0)) % 9973;
  return sum % HUES;
}
