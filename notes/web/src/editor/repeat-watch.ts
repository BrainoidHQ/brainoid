import { $countLines, $removeRepeatedLine } from '@brainoid/notes-document';
import { COLLABORATION_TAG, type LexicalEditor } from 'lexical';

/** 動かしてから、これより後に増えた行は、同時に動かしたせいではない。 */
const WATCH_MS = 30_000;

/**
 * 2人が同時に同じ行をまたぐと、その行が2つになる。消えるより安全なので勝手には直さず、
 * 動かした本人に知らせる。
 */
export class RepeatWatch {
  private readonly editor: LexicalEditor;
  private readonly onRepeated: (text: string | null) => void;
  /** またいだ行の文字と、そのときに同じ行がいくつあったか。 */
  private readonly crossed = new Map<string, { count: number; at: number }>();
  private repeated: string | null = null;
  private readonly remove: () => void;

  constructor(editor: LexicalEditor, onRepeated: (text: string | null) => void) {
    this.editor = editor;
    this.onRepeated = onRepeated;
    this.remove = editor.registerUpdateListener(({ tags, editorState }) => {
      if (this.crossed.size === 0) return;
      const isRemote = tags.has(COLLABORATION_TAG);
      editorState.read(() => this.$check(isRemote));
    });
  }

  /** 行を動かした更新の中から呼ぶ。 */
  expect(text: string): void {
    if (text.trim()) this.crossed.set(text, { count: $countLines(text), at: Date.now() });
  }

  removeOne(): void {
    const text = this.repeated;
    if (text !== null) this.editor.update(() => $removeRepeatedLine(text));
  }

  keepBoth(): void {
    if (this.repeated !== null) this.crossed.delete(this.repeated);
    this.show(null);
  }

  dispose(): void {
    this.remove();
  }

  private $check(isRemote: boolean): void {
    for (const [text, { count, at }] of this.crossed) {
      const isMore = $countLines(text) > count;
      if (text === this.repeated && !isMore) {
        this.crossed.delete(text);
        this.show(null);
      } else if (this.repeated === null) {
        if (isMore && isRemote) this.show(text);
        else if (at < Date.now() - WATCH_MS) this.crossed.delete(text);
      }
    }
  }

  private show(text: string | null): void {
    this.repeated = text;
    this.onRepeated(text);
  }
}
