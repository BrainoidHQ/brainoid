import type { ReplyProblem } from '@brainoid/contract';
import type { Price, Usage } from './pricing.ts';

/**
 * AIのモデルとの約束。ほかの会社のモデルに替えるときは、これを満たすものを1つ作る。
 * 本文、文脈、費用、上限のことは、モデルの側は何も知らない。
 */
export interface Model {
  readonly name: string;
  readonly price: Price;
  start(options: StartOptions): Conversation;
}

export interface StartOptions {
  system: string;
  prompt: string;
  tools: readonly Tool[];
  /**
   * 入れると、モデルの側の機能でWebを検索できる。検索では、こちらのサーバーは外のサイトにつながない。
   * 検索が止められている環境では、検索なしで続ける。
   */
  webSearch?: { maxUses: number; timeZone: string };
}

export interface Tool {
  name: string;
  description: string;
  /** 受け取る値は、どれも文字。 */
  input: Record<string, string>;
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResult {
  id: string;
  text: string;
}

export interface Turn {
  /** 前の回で頼まれた道具の結果。最初の回は空。 */
  results: readonly ToolResult[];
  /** falseなら、これ以上は調べずに答える。 */
  mayUseTools: boolean;
  maxTokens: number;
  signal: AbortSignal;
}

/** これまでのやり取りは、モデルの側が覚えている。 */
export interface Conversation {
  next(turn: Turn): AsyncIterable<ModelEvent>;
}

export type ModelEvent =
  | { type: 'text'; text: string }
  /** この回で、ここまでに使った分。後から来たものほど新しい。 */
  | { type: 'usage'; usage: Usage }
  /** Web検索で見つかったページ。失敗したら空。tokensは、続きを頼むときに増える分の見積もり。 */
  | { type: 'found'; urls: string[]; tokens: number }
  /** いま書いた文章のもとになった、Webのページ。 */
  | { type: 'cited'; url: string; title: string | null }
  /** pausedは、検索が長引いて途中で返ってきた印。そのまま続きを頼む。 */
  | {
      type: 'end';
      reason: 'done' | 'tools' | 'paused' | 'too_long' | 'refused';
      calls: ToolCall[];
    };

/** モデルに届かなかったか、断られた。 */
export class ModelError extends Error {
  readonly problem: ReplyProblem;

  constructor(problem: ReplyProblem, cause: unknown) {
    super('AIを呼び出せませんでした', { cause });
    this.name = 'ModelError';
    this.problem = problem;
  }
}
