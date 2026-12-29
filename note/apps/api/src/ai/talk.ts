import type { ReplyProblem } from '@brainoid/contract';
import type { Model, StartOptions, ToolCall, ToolResult } from './model.ts';
import { costOf, NO_USAGE, type Price, type Usage } from './pricing.ts';
import type { WebSource } from './web.ts';

const OUTPUT_MAX = 8_000;
/** これより短くしか書けないなら、もう一度は聞かない。 */
const OUTPUT_MIN = 1_000;
/** これだけ残っていなければ、調べるのをやめて、わかった分で答えてもらう。 */
const OUTPUT_TO_GO_ON = 4_000;
/** 1文字あたりのトークン数の、多めの見積もり。 */
export const TOKENS_PER_CHARACTER = 1.4;
/** Web検索1回で増える、読む分の見積もり。 */
const TOKENS_PER_SEARCH = 8_000;

/** この数だけWebを検索したときに増える費用の、見積もり。 */
export const searchCost = (searches: number, price: Price) =>
  costOf({ ...NO_USAGE, cacheWrite: searches * TOKENS_PER_SEARCH, searches }, price);

interface TalkOptions extends StartOptions {
  model: Model;
  /** 使ってよい費用（100万分の1ドル）。超えそうになったら、調べるのをやめて答えてもらう。 */
  limit: number;
  turnsMax: number;
  signal: AbortSignal;
  onText(text: string): void;
  onFound?(urls: string[]): void;
  onCited?(source: WebSource): void;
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
  /** あと何回、Webを検索してよいか。 */
  private searches: number;

  constructor(options: TalkOptions) {
    this.options = options;
    const { system, prompt, tools, webSearch } = options;
    const characters = system.length + prompt.length + JSON.stringify(tools).length;
    this.context = characters * TOKENS_PER_CHARACTER;
    this.searches = webSearch?.maxUses ?? 0;
    // 渡す文章が長くて、答える分が残らないなら、検索する数を減らす。
    while (this.searches > 0 && this.affordable(this.searches) < OUTPUT_TO_GO_ON) this.searches--;
  }

  /** 最後まで進める。終わりまで届かなかったら、その理由を返す。 */
  async run(): Promise<ReplyProblem | null> {
    const { model, system, prompt, tools, webSearch, turnsMax, signal } = this.options;
    const conversation = model.start({
      system,
      prompt,
      tools,
      ...(webSearch && this.searches
        ? { webSearch: { ...webSearch, maxUses: this.searches } }
        : {}),
    });
    let results: ToolResult[] = [];
    for (let turn = 1; ; turn++) {
      const maySpend = this.affordable(this.searches);
      const mayUseTools = turn < turnsMax && maySpend >= OUTPUT_TO_GO_ON;
      // もう調べないなら、検索のために取っておく分も、答えに回せる。
      const maxTokens = mayUseTools ? maySpend : this.affordable(0);
      if (maxTokens < OUTPUT_MIN || turn > turnsMax + 1) return 'too_long';
      const calls: ToolCall[] = [];
      let isOver = false;
      for await (const event of conversation.next({ results, mayUseTools, maxTokens, signal })) {
        if (event.type === 'text') {
          this.currentText += event.text.length;
          this.options.onText(event.text);
        } else if (event.type === 'usage') this.current = event.usage;
        else if (event.type === 'found') {
          this.searches = Math.max(0, this.searches - 1);
          this.context += event.tokens;
          this.options.onFound?.(event.urls);
        } else if (event.type === 'cited') {
          this.options.onCited?.({ url: event.url, title: event.title });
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

  /** この回で書かせてよい長さ。この数だけWebを検索しても、1回の上限に収まるようにする。 */
  private affordable(searches: number): number {
    const { limit, model } = this.options;
    const { price } = model;
    const next = costOf({ ...NO_USAGE, cacheWrite: this.context }, price);
    const left = limit - costOf(this.spent, price) - next - searchCost(searches, price);
    return Math.min(OUTPUT_MAX, Math.floor(left / price.output));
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
