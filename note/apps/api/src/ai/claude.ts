import { APIError, APIUserAbortError } from '@anthropic-ai/sdk';
import type {
  MessageParam,
  StopReason,
  TextBlockParam,
  ToolResultBlockParam,
  ToolUnion,
  WebSearchToolResultBlockContent,
} from '@anthropic-ai/sdk/resources/messages';
import { AnthropicVertex, type ClientOptions } from '@anthropic-ai/vertex-sdk';
import { type Conversation, type Model, ModelError, type ModelEvent, type Tool } from './model.ts';
import { NO_USAGE, priceOf, type Usage } from './pricing.ts';

interface ClaudeOptions {
  model: string;
  /** Google Cloudのプロジェクトと場所。globalなら、空いている地域で動く。 */
  projectId: string;
  location: string;
  /** 試験で、つなぎ先を代役にする。 */
  client?: Partial<ClientOptions>;
}

/** 途中まで調べた分を、次の回で安く読み直すための印。1回のやり取りに4つまで付けられる。 */
const CACHE = { type: 'ephemeral' } as const;

/** Google Cloudの中で動くClaude。鍵は持たず、サービスアカウントの権限で呼ぶ。 */
export function createClaude({ model, projectId, location, client }: ClaudeOptions): Model {
  const price = priceOf(model, location);
  const vertex = new AnthropicVertex({ projectId, region: location, maxRetries: 2, ...client });

  return {
    name: model,
    price,
    start({ system, prompt, tools, webSearch }): Conversation {
      const messages: MessageParam[] = [{ role: 'user', content: prompt }];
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
      return {
        async *next({ results, mayUseTools, maxTokens, signal }): AsyncGenerator<ModelEvent> {
          if (results.length) messages.push({ role: 'user', content: toToolResults(results) });
          try {
            const stream = vertex.messages.stream(
              {
                model,
                max_tokens: maxTokens,
                system,
                messages,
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
              if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
                yield { type: 'text', text: event.delta.text };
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
            messages.push({ role: 'assistant', content: message.content });
            yield {
              type: 'end',
              reason: toReason(message.stop_reason),
              calls: message.content.flatMap((block) =>
                block.type === 'tool_use'
                  ? [{ id: block.id, name: block.name, input: toRecord(block.input) }]
                  : [],
              ),
            };
          } catch (error) {
            throw signal.aborted || error instanceof APIUserAbortError ? error : toProblem(error);
          }
        },
      };
    },
  };
}

function toToolResults(results: readonly { id: string; text: string }[]): ToolResultBlockParam[] {
  return results.map(({ id, text }, index) => ({
    type: 'tool_result',
    tool_use_id: id,
    content: [{ type: 'text', text } satisfies TextBlockParam],
    ...(index === results.length - 1 ? { cache_control: CACHE } : {}),
  }));
}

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
