import type { ReplyProblem } from '@brainoid/contract';
import type { Model, StartOptions, ToolCall, ToolResult } from './model.ts';
import { costOf, NO_USAGE, type Usage } from './pricing.ts';

const OUTPUT_MAX = 8_000;
/** これより短くしか書けないなら、もう一度は聞かない。 */
const OUTPUT_MIN = 1_000;
/** これだけ残っていなければ、調べるのをやめて、わかった分で答えてもらう。 */
const OUTPUT_TO_GO_ON = 4_000;
/** 1文字あたりのトークン数の、多めの見積もり。 */
export const TOKENS_PER_CHARACTER = 1.4;
/** Web検索1回で増える、読む分の見積もり。 */
const TOKENS_PER_SEARCH = 8_000;

interface TalkOptions extends StartOptions {
  model: Model;
  /** 使ってよい費用（100万分の1ドル）。超えそうになったら、調べるのをやめて答えてもらう。 */
  limit: number;
  turnsMax: number;
  signal: AbortSignal;
  onText(text: string): void;
  onFound?(urls: string[]): void;
  runTool(call: ToolCall): Promise<string>;
}

/** 1つの頼みごとについての、AIとのやり取り。道具の呼び出しと、費用の勘定を受け持つ。 */
export class Talk {
  private readonly options: TalkOptions;
  /** 終わった回の合計と、いまの回。 */
  private spent: Usage = NO_USAGE;
  private current: Usage = NO_USAGE;
  private currentText = 0;
  /** 次の回に渡す文章の、およそのトークン数。 */
  private context: number;

  constructor(options: TalkOptions) {
    this.options = options;
    const { system, prompt, tools } = options;
    const characters = system.length + prompt.length + JSON.stringify(tools).length;
    this.context = characters * TOKENS_PER_CHARACTER;
  }

  /** 最後まで進める。終わりまで届かなかったら、その理由を返す。 */
  async run(): Promise<ReplyProblem | null> {
    const { model, turnsMax, signal } = this.options;
    const conversation = model.start(this.options);
    let results: ToolResult[] = [];
    for (let turn = 1; ; turn++) {
      const maxTokens = this.affordable();
      if (maxTokens < OUTPUT_MIN || turn > turnsMax + 1) return 'too_long';
      const mayUseTools = turn < turnsMax && maxTokens >= OUTPUT_TO_GO_ON;
      const calls: ToolCall[] = [];
      let isOver = false;
      for await (const event of conversation.next({ results, mayUseTools, maxTokens, signal })) {
        if (event.type === 'text') {
          this.currentText += event.text.length;
          this.options.onText(event.text);
        } else if (event.type === 'usage') this.current = event.usage;
        else if (event.type === 'found') {
          this.context += event.tokens;
          this.options.onFound?.(event.urls);
        } else {
          this.settle();
          if (event.reason === 'refused' || event.reason === 'too_long') return event.reason;
          calls.push(...event.calls);
          // 使わないように頼んだのに道具を呼んできたら、そこで終わりにする。
          const isAsking = event.reason === 'tools' && mayUseTools && calls.length > 0;
          isOver = !isAsking && event.reason !== 'paused';
        }
        signal.throwIfAborted();
      }
      if (isOver) return null;
      results = [];
      for (const call of calls) {
        const text = await this.options.runTool(call);
        signal.throwIfAborted();
        results.push({ id: call.id, text });
        this.context += text.length * TOKENS_PER_CHARACTER;
      }
      // 調べる前に何か書いていたら、続きは次の行から。
      if (calls.length) this.options.onText('\n');
    }
  }

  /** この回で書かせてよい長さ。1回の上限に収まるようにする。 */
  private affordable(): number {
    const { model, limit, webSearch } = this.options;
    const searches = webSearch?.maxUses ?? 0;
    const next: Usage = {
      ...NO_USAGE,
      cacheWrite: this.context + searches * TOKENS_PER_SEARCH,
      searches,
    };
    const left = limit - costOf(this.spent, model.price) - costOf(next, model.price);
    return Math.min(OUTPUT_MAX, Math.floor(left / model.price.output));
  }

  private settle(): void {
    const total = this.total();
    this.context += total.output - this.spent.output;
    this.spent = total;
    this.current = NO_USAGE;
    this.currentText = 0;
  }

  /** 途中で止めた回は、出力の数が届かない。書いた文字の数より少なくは見積もらない。 */
  total(): Usage {
    const { spent, current } = this;
    return {
      input: spent.input + current.input,
      cacheWrite: spent.cacheWrite + current.cacheWrite,
      cacheRead: spent.cacheRead + current.cacheRead,
      output: spent.output + Math.max(current.output, this.currentText),
      searches: spent.searches + current.searches,
    };
  }

  cost(): number {
    return costOf(this.total(), this.options.model.price);
  }
}
