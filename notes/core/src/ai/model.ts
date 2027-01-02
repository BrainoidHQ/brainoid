import type { ReplyProblem } from '@brainoid/notes-contract';
import type { Price, Usage } from './pricing.ts';

/**
 * AIのモデルとの約束。ほかの会社のモデルに替えるときは、これを満たすものを1つ作る。
 * 本文、文脈、費用、上限のことは、モデルの側は何も知らない。
 */
export interface Model {
  readonly name: string;
  readonly price: Price;
  /** 記事を丸ごと読む機能（webReading）があるか。 */
  readonly canReadArticles: boolean;
  start(options: StartOptions): Conversation;
}

export interface StartOptions {
  system: string;
  prompt: string;
  tools: readonly Tool[];
  /**
   * 入れると、モデルの側の機能でWebを検索できる。検索では、こちらのサーバーは外部のサイトにつながない。
   * 止められている環境では、Webなしで続ける。
   */
  webSearch?: WebSearch;
  /** 入れると、記事を丸ごと読める。読めないモデルでは、何も起きない。 */
  webReading?: WebReading;
  /** 入れると、答えの文章が、このJSON Schemaどおりの形になる。 */
  answer?: object;
  /** 考える量。省くと、画面の前で待っている人のために、控えめにする。 */
  effort?: Effort;
}

export const EFFORTS = ['low', 'medium', 'high'] as const;
export type Effort = (typeof EFFORTS)[number];

export interface WebSearch {
  maxUses: number;
  timeZone: string;
}

export interface WebReading {
  maxUses: number;
  /** 記事1つから読む量の上限。 */
  maxTokens: number;
  /**
   * 開いてよいURLを決める道具。モデルが開けるのは、この道具の答えに書かれたURLと、検索で見つかったURLだけ。
   * 本文や、ほかの道具の答えや、読んだ記事に書かれているだけのURLは、開けない。
   */
  permit: Tool;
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
  /** 丸ごと読んだ記事。読めなかったらnull。 */
  | { type: 'read'; url: string | null; tokens: number }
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
