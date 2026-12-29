import { APIError, APIUserAbortError } from '@anthropic-ai/sdk';
import type {
  ContentBlock,
  StopReason,
  TextBlockParam,
  ToolResultBlockParam,
  ToolUnion,
  WebSearchToolResultBlockContent,
} from '@anthropic-ai/sdk/resources/messages';
import { AnthropicVertex, type ClientOptions } from '@anthropic-ai/vertex-sdk';
import { log } from '../log.ts';
import {
  type Conversation,
  type Model,
  ModelError,
  type ModelEvent,
  type Tool,
  type Turn,
} from './model.ts';
import { NO_USAGE, priceOf, type Usage } from './pricing.ts';

interface ClaudeOptions {
  model: string;
  /** Google Cloudのプロジェクトと場所。globalなら、空いている地域で動く。 */
  projectId: string;
  location: string;
  /** 試験で、つなぎ先を代役にする。 */
  client?: Partial<ClientOptions>;
}

/** ここまでを次の回で安く読み直すための印。1回に4つまでしか付けられない。 */
const CACHE = { type: 'ephemeral' } as const;

/** 頼みごとと、道具の結果と、届いた答え。前に送った分は、書き換えると断られるので、足すだけにする。 */
type History = (
  | { role: 'user'; content: (TextBlockParam | ToolResultBlockParam)[] }
  | { role: 'assistant'; content: ContentBlock[] }
)[];

/** Google Cloudの中で動くClaude。鍵は持たず、サービスアカウントの権限で呼ぶ。 */
export function createClaude({ model, projectId, location, client }: ClaudeOptions): Model {
  const price = priceOf(model, location);
  const vertex = new AnthropicVertex({ projectId, region: location, maxRetries: 2, ...client });

  return {
    name: model,
    price,
    start({ system, prompt, tools, webSearch }): Conversation {
      const history: History = [{ role: 'user', content: [{ type: 'text', text: prompt }] }];
      const allTools: ToolUnion[] = tools.map(toToolParam);
      if (webSearch) {
        allTools.push({
          // Google Cloudで使えるのは、この版だけ。
          type: 'web_search_20250305',
          name: 'web_search',
          max_uses: webSearch.maxUses,
          user_location: { type: 'approximate', timezone: webSearch.timeZone },
        });
      }

      async function* send({ mayUseTools, maxTokens, signal }: Turn): AsyncGenerator<ModelEvent> {
        const stream = vertex.messages.stream(
          {
            model,
            max_tokens: maxTokens,
            system,
            messages: withCache(history),
            tools: allTools,
            tool_choice: { type: mayUseTools ? 'auto' : 'none' },
            // 考える量は控えめに。書いている人は、画面の前で待っている。
            thinking: { type: 'adaptive' },
            output_config: { effort: 'low' },
          },
          { signal },
        );
        let usage = NO_USAGE;
        for await (const event of stream) {
          if (event.type === 'content_block_delta') {
            const { delta } = event;
            if (delta.type === 'text_delta') yield { type: 'text', text: delta.text };
            else if (
              delta.type === 'citations_delta' &&
              delta.citation.type === 'web_search_result_location'
            ) {
              yield { type: 'cited', url: delta.citation.url, title: delta.citation.title };
            }
          } else if (
            event.type === 'content_block_start' &&
            event.content_block.type === 'web_search_tool_result'
          ) {
            yield readFound(event.content_block.content);
          } else if (event.type === 'message_start') {
            usage = readUsage(event.message.usage, usage);
            yield { type: 'usage', usage };
          } else if (event.type === 'message_delta') {
            usage = readUsage(event.usage, usage);
            yield { type: 'usage', usage };
          }
        }
        const message = await stream.finalMessage();
        // 考えた跡も含めて、届いたままを返さないと、続きを断られる。
        history.push({ role: 'assistant', content: message.content });
        yield {
          type: 'end',
          reason: toReason(message.stop_reason),
          calls: message.content.flatMap((block) =>
            block.type === 'tool_use'
              ? [{ id: block.id, name: block.name, input: toRecord(block.input) }]
              : [],
          ),
        };
      }
      /**
       * Google Cloudの組織の決まりで検索が止められていると、検索の道具を渡しただけで、頼みごとの全体が断られる。
       * 始める前に断られたのなら、検索だけを外して、ノートの中だけで答える。
       */
      const canDropSearch = (error: unknown) =>
        allTools.length > tools.length &&
        history.length === 1 &&
        error instanceof APIError &&
        (error.status === 400 || error.status === 403);

      return {
        async *next(turn): AsyncGenerator<ModelEvent> {
          const { results, signal } = turn;
          if (results.length) history.push({ role: 'user', content: results.map(toToolResult) });
          try {
            try {
              yield* send(turn);
            } catch (error) {
              if (!canDropSearch(error)) throw error;
              allTools.pop();
              yield* send(turn);
              log.warn({ err: error }, 'Web検索を断られたので、検索なしで続けました');
            }
          } catch (error) {
            throw signal.aborted || error instanceof APIUserAbortError ? error : toProblem(error);
          }
        },
      };
    },
  };
}

/** 最初の頼みと、いちばん新しい結果の終わりに印を付ける。検索結果には、ほかに印があれば自動で付く。 */
function withCache(history: History): History {
  const latest = history.findLastIndex(({ role }) => role === 'user');
  return history.map((message, index) =>
    message.role === 'user' && (index === 0 || index === latest)
      ? {
          role: 'user',
          content: message.content.map((block, at) =>
            at === message.content.length - 1 ? { ...block, cache_control: CACHE } : block,
          ),
        }
      : message,
  );
}

const toToolResult = ({ id, text }: { id: string; text: string }): ToolResultBlockParam => ({
  type: 'tool_result',
  tool_use_id: id,
  content: [{ type: 'text', text }],
});

const toToolParam = ({ name, description, input }: Tool) => ({
  name,
  description,
  input_schema: {
    type: 'object' as const,
    properties: Object.fromEntries(
      Object.entries(input).map(([key, about]) => [key, { type: 'string', description: about }]),
    ),
    required: Object.keys(input),
  },
});

const toRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? { ...value } : {};

/** 検索の失敗は、AIにはもう伝わっている。こちらでは、見つからなかったのと同じに扱う。 */
function readFound(content: WebSearchToolResultBlockContent): ModelEvent {
  const results = Array.isArray(content) ? content : [];
  const size = results.reduce((sum, result) => sum + result.encrypted_content.length, 0);
  // 中身は暗号になっていて読めない。長さから、およその量だけを見積もる。
  return {
    type: 'found',
    urls: results.map((result) => result.url),
    tokens: Math.ceil(size / 4),
  };
}

/** 後から届く知らせには、変わった分だけが入っていることがある。 */
const readUsage = (
  usage: {
    input_tokens?: number | null;
    cache_creation_input_tokens?: number | null;
    cache_read_input_tokens?: number | null;
    output_tokens?: number | null;
    server_tool_use?: { web_search_requests: number } | null;
  },
  before: Usage,
): Usage => ({
  input: usage.input_tokens ?? before.input,
  cacheWrite: usage.cache_creation_input_tokens ?? before.cacheWrite,
  cacheRead: usage.cache_read_input_tokens ?? before.cacheRead,
  output: usage.output_tokens ?? before.output,
  searches: usage.server_tool_use?.web_search_requests ?? before.searches,
});

function toReason(reason: StopReason | null) {
  switch (reason) {
    case 'tool_use':
      return 'tools';
    case 'pause_turn':
      return 'paused';
    case 'refusal':
      return 'refused';
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'too_long';
    default:
      return 'done';
  }
}

/** 待てば通るものと、設定を直さないと通らないものを分ける。 */
function toProblem(error: unknown): ModelError {
  const status = error instanceof APIError ? error.status : undefined;
  const isBusy = error instanceof APIError && (!status || status === 429 || status >= 500);
  return new ModelError(isBusy ? 'busy' : 'unavailable', error);
}
