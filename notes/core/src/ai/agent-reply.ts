import { finishedLength } from '@brainoid/notes-document';

/** エージェントが、返事の始まりと終わりに付ける印。頼み方（prompt.ts）と、ここの読み方をそろえる。 */
export const REPLY_START = '<reply>';
export const REPLY_END = '</reply>';

/**
 * メンションで頼まれたエージェントの文章から、返事だけを、確かめ終わった行から順に渡す。
 *
 * - 本文に書いたものは取り消せないので、道具を使う前の独り言は渡さない。独り言か返事かは、
 *   最後まで読まないとわからないので、返事には印を付けてもらう。印を忘れたときは、
 *   道具を使い終わってから書いた文章の全体を、返事とみなす
 * - 書いてはいけない行き先は、行の終わりまで読まないと見分けられない。書きかけの行は渡さない
 */
export class AgentReply {
  /** 渡してよい形に直す。行の途中で切った文章を渡してはいけない。 */
  private readonly tidy: (markdown: string) => string;
  private readonly write: (text: string) => void;
  /** 届いて、まだ渡しても捨ててもいない分。 */
  private rest = '';
  private isInside = false;
  /** 前に道具を使ってからここまでに、印があったか。 */
  private isMarked = false;
  hasWritten = false;

  constructor(tidy: (markdown: string) => string, write: (text: string) => void) {
    this.tidy = tidy;
    this.write = write;
  }

  push(text: string): void {
    this.rest += text;
    for (;;) {
      const mark = this.isInside ? REPLY_END : REPLY_START;
      const at = this.rest.indexOf(mark);
      if (at === -1) break;
      const before = this.take(at);
      if (this.isInside) this.release(before);
      this.take(mark.length);
      this.isInside = !this.isInside;
      this.isMarked = true;
    }
    if (this.isInside) this.release(this.take(finishedLength(this.rest)));
  }

  /** 道具を使う。印の外に書いたことは、独り言だったので捨てる。 */
  restart(): void {
    const left = this.take(this.rest.length);
    if (this.isInside) this.release(left);
    this.isInside = false;
    this.isMarked = false;
  }

  /** もう続きは来ない。 */
  end(): void {
    const left = this.take(this.rest.length);
    if (this.isInside || !this.isMarked) this.release(left);
  }

  private take(length: number): string {
    const text = this.rest.slice(0, length);
    this.rest = this.rest.slice(length);
    return text;
  }

  private release(markdown: string): void {
    const text = this.tidy(markdown).replace(/^\n+|\n+$/g, '');
    if (!text.trim()) return;
    // 次に渡す分とつながって、別の意味にならないように、必ず行を終える。
    this.write(`${text}\n`);
    this.hasWritten = true;
  }
}
