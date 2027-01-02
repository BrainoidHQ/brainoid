import type { ReplyProblem } from '@brainoid/notes-contract';
import type { Model, StartOptions, ToolCall, ToolResult } from './model.ts';
import { costOf, NO_USAGE, type Price, rateFor, type Usage } from './pricing.ts';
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

/** Webを検索する数と、記事を読む数。 */
interface WebUses {
  searches: number;
  reads: number;
}
const NO_WEB: WebUses = { searches: 0, reads: 0 };

interface TalkOptions extends StartOptions {
  model: Model;
  /** 使ってよい費用（100万分の1ドル）。超えそうになったら、調べるのをやめて答えてもらう。 */
  limit: number;
  turnsMax: number;
  signal: AbortSignal;
  onText(text: string): void;
  /** Webで、このURLのページが見つかったか、記事を読んだ。 */
  onFound?(urls: string[]): void;
  onCited?(source: WebSource): void;
  runTool(call: ToolCall): Promise<string>;
}

/** 1つの頼みごとについての、AIとのやり取り。道具の呼び出しと、費用の勘定を受け持つ。 */
export class Talk {
  private readonly options: TalkOptions;
  /** 終わった回の合計と、いまの回。 */
  private spent: Usage = NO_USAGE;
  private spentCost = 0;
  private current: Usage = NO_USAGE;
  private currentText = 0;
  /** 次の回に渡す文章の、およそのトークン数。 */
  private context: number;
  /** あと何回、Webを調べてよいか。 */
  private readonly web: WebUses;

  constructor(options: TalkOptions) {
    this.options = options;
    const { system, prompt, tools, webSearch, webReading } = options;
    const characters = system.length + prompt.length + JSON.stringify(tools).length;
    this.context = characters * TOKENS_PER_CHARACTER;
    this.web = { searches: webSearch?.maxUses ?? 0, reads: webReading?.maxUses ?? 0 };
    this.fitWeb();
  }

  /** 答える分が残るように、Webを調べる数を減らす。渡す文章が長いほど、調べられる数は少なくなる。 */
  private fitWeb(): void {
    const { web } = this;
    while (web.searches + web.reads > 0 && this.affordable(web) < OUTPUT_TO_GO_ON) {
      if (web.reads >= web.searches) web.reads--;
      else web.searches--;
    }
  }

  private startOptions(): StartOptions {
    const { system, prompt, tools, webSearch, webReading, answer, effort } = this.options;
    const { searches, reads } = this.web;
    return {
      system,
      prompt,
      tools,
      ...(answer ? { answer } : {}),
      ...(effort ? { effort } : {}),
      ...(webSearch && searches > 0 ? { webSearch: { ...webSearch, maxUses: searches } } : {}),
      ...(webReading && reads > 0 ? { webReading: { ...webReading, maxUses: reads } } : {}),
    };
  }

  /** 最後まで進める。終わりまで届かなかったら、その理由を返す。 */
  async run(): Promise<ReplyProblem | null> {
    const { model, turnsMax, signal } = this.options;
    const conversation = model.start(this.startOptions());
    let results: ToolResult[] = [];
    for (let turn = 1; ; turn++) {
      const maySpend = this.affordable(this.web);
      const mayUseTools = turn < turnsMax && maySpend >= OUTPUT_TO_GO_ON;
      // もう調べないなら、Webのために取っておく分も、答えに回せる。
      const maxTokens = mayUseTools ? maySpend : this.affordable(NO_WEB);
      if (maxTokens < OUTPUT_MIN || turn > turnsMax + 1) return 'too_long';
      const calls: ToolCall[] = [];
      let isOver = false;
      for await (const event of conversation.next({ results, mayUseTools, maxTokens, signal })) {
        if (event.type === 'text') {
          this.currentText += event.text.length;
          this.options.onText(event.text);
        } else if (event.type === 'usage') this.current = event.usage;
        else if (event.type === 'found') {
          this.web.searches = Math.max(0, this.web.searches - 1);
          this.context += event.tokens;
          this.options.onFound?.(event.urls);
        } else if (event.type === 'read') {
          this.web.reads = Math.max(0, this.web.reads - 1);
          this.context += event.tokens;
          this.options.onFound?.(event.url ? [event.url] : []);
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

  /** この回で書かせてよい長さ。この数だけWebを調べても、1回の上限に収まるようにする。 */
  private affordable({ searches, reads }: WebUses): number {
    const { limit, model, webReading } = this.options;
    const { price } = model;
    const found = reads * (webReading?.maxTokens ?? 0) + searches * TOKENS_PER_SEARCH;
    const prompt = this.context + found;
    const next = costOf({ ...NO_USAGE, cacheWrite: prompt, searches }, price);
    const left = limit - this.spentCost - next;
    return Math.min(OUTPUT_MAX, Math.floor(left / (price.output * rateFor(prompt, price))));
  }

  private settle(): void {
    const total = this.total();
    this.context += total.output - this.spent.output;
    this.spentCost = this.cost();
    this.spent = total;
    this.current = NO_USAGE;
    this.currentText = 0;
  }

  /** 途中で止めた回は、出力の数が届かない。書いた文字の数より少なくは見積もらない。 */
  private latest(): Usage {
    return { ...this.current, output: Math.max(this.current.output, this.currentText) };
  }

  total(): Usage {
    const { spent } = this;
    const latest = this.latest();
    return {
      input: spent.input + latest.input,
      cacheWrite: spent.cacheWrite + latest.cacheWrite,
      cacheRead: spent.cacheRead + latest.cacheRead,
      output: spent.output + latest.output,
      searches: spent.searches + latest.searches,
    };
  }

  cost(): number {
    return this.spentCost + costOf(this.latest(), this.options.model.price);
  }
}
