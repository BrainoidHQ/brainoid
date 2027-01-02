import Anthropic, { APIError, APIUserAbortError } from '@anthropic-ai/sdk';
import { oidcFederationProvider } from '@anthropic-ai/sdk/lib/credentials/oidc-federation';
import { WorkloadIdentityError } from '@anthropic-ai/sdk/lib/credentials/types';
import type {
  ContentBlock,
  Messages,
  StopReason,
  TextBlockParam,
  TextCitation,
  ToolResultBlockParam,
  ToolUnion,
  WebFetchToolResultBlock,
  WebSearchToolResultBlockContent,
} from '@anthropic-ai/sdk/resources/messages';
import { AnthropicVertex } from '@anthropic-ai/vertex-sdk';
import { type AuthClient, GoogleAuth } from 'google-auth-library';
import { log } from '../log.ts';
import {
  type Conversation,
  type Model,
  ModelError,
  type ModelEvent,
  type StartOptions,
  type Tool,
  type Turn,
} from './model.ts';
import { NO_USAGE, priceOf, type Usage } from './pricing.ts';

/** GoogleのModel GardenにあるClaude。 */
interface OnGoogleCloud {
  provider: 'google-cloud';
  projectId: string;
}

/** Anthropicと直接契約したClaude。答えは同じで、記事を丸ごと読む機能もある。 */
interface OnAnthropic {
  provider: 'anthropic';
  organizationId: string;
  /** Google Cloudの身分証明を、Anthropicの中のだれとして扱うか。Anthropicの画面で決める。 */
  federationRuleId: string;
  serviceAccountId: string;
  /** 費用と上限を数える場所。 */
  workspaceId: string;
}

/** 開発者が `ant auth login` でログインしたClaude。手元で測るときだけに使い、サーバーでは使わない。 */
interface SignedIn {
  provider: 'signed-in';
}

type ClaudeOptions = (OnGoogleCloud | OnAnthropic | SignedIn) & {
  model: string;
  /** 動かす場所。globalなら、空いている地域で動く。 */
  location: string;
  /** 試験で、つなぎ先と身分証明を代役にする。 */
  client?: { fetch: typeof fetch; authClient: AuthClient; maxRetries: number };
};

/** Anthropicのつなぎ先。身分証明のあて先も兼ねる。 */
const ANTHROPIC = 'https://api.anthropic.com';

/** ここまでを次の回で安く読み直すための印。1回に4つまでしか付けられない。 */
const CACHE = { type: 'ephemeral' } as const;

/** 頼みごとと、道具の結果と、届いた答え。前に送った分は、書き換えると断られるので、足すだけにする。 */
type History = (
  | { role: 'user'; content: (TextBlockParam | ToolResultBlockParam)[] }
  | { role: 'assistant'; content: ContentBlock[] }
)[];

/** サーバーは、どちらにつなぐときも鍵を持たない。Google Cloudのサービスアカウントとして名乗る。 */
export function createClaude(options: ClaudeOptions): Model {
  const { model, location, provider } = options;
  const price = priceOf(model, location);
  const claude = connect(options);
  const canReadArticles = provider === 'anthropic';
  // Google Cloudでは、つなぎ先のURLが地域を決める。
  const region = provider === 'google-cloud' ? {} : { inference_geo: location };

  return {
    name: model,
    price,
    canReadArticles,
    start(request): Conversation {
      const { system, prompt, tools, webSearch, webReading, answer, effort = 'low' } = request;
      const history: History = [{ role: 'user', content: [{ type: 'text', text: prompt }] }];
      const ownTools: ToolUnion[] = tools.map(toToolParam);
      const webTools = toWebTools({
        webSearch,
        webReading: canReadArticles ? webReading : undefined,
      });
      let isWebOffered = webTools.length > 0;
      /** 読んだ記事。届いた順。 */
      const articles: Article[] = [];

      async function* send({ mayUseTools, maxTokens, signal }: Turn): AsyncGenerator<ModelEvent> {
        const offered = isWebOffered ? [...ownTools, ...webTools] : ownTools;
        const stream = claude.stream(
          {
            model,
            max_tokens: maxTokens,
            system,
            messages: withCache(history),
            // 道具がないのに、使い方だけを渡すと断られる。
            ...(offered.length
              ? { tools: offered, tool_choice: { type: mayUseTools ? 'auto' : 'none' } as const }
              : {}),
            thinking: { type: 'adaptive' },
            output_config: {
              effort,
              ...(answer
                ? { format: { type: 'json_schema' as const, schema: { ...answer } } }
                : {}),
            },
            ...region,
          },
          { signal },
        );
        let usage = NO_USAGE;
        for await (const event of stream) {
          if (event.type === 'content_block_delta') {
            const { delta } = event;
            if (delta.type === 'text_delta') yield { type: 'text', text: delta.text };
            else if (delta.type === 'citations_delta') {
              const source = sourceOf(delta.citation, articles);
              if (source) yield { type: 'cited', ...source };
            }
          } else if (event.type === 'content_block_start') {
            const { content_block: block } = event;
            if (block.type === 'web_search_tool_result') yield readFound(block.content);
            else if (block.type === 'web_fetch_tool_result') {
              const article = readArticle(block.content, webReading?.maxTokens ?? 0);
              if (article) articles.push(article);
              yield { type: 'read', url: article?.url ?? null, tokens: article?.tokens ?? 0 };
            }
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
       * 組織の決まりでWebが止められていると、道具を渡しただけで、頼みごとの全体が断られる。
       * 始める前に断られたのなら、Webだけを外して、ノートの中だけで答える。
       */
      const canDropWeb = (error: unknown) =>
        isWebOffered &&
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
              if (!canDropWeb(error)) throw error;
              isWebOffered = false;
              yield* send(turn);
              log.warn({ err: error }, 'Web検索を拒否されたため、Webなしで続行しました');
            }
          } catch (error) {
            throw signal.aborted || error instanceof APIUserAbortError ? error : toProblem(error);
          }
        },
      };
    },
  };
}

/** どちらも、送る中身と届く形は同じ。 */
function connect(options: ClaudeOptions): Pick<Messages, 'stream'> {
  const { location, client } = options;
  if (options.provider === 'google-cloud') {
    const { projectId } = options;
    return new AnthropicVertex({ projectId, region: location, maxRetries: 2, ...client }).messages;
  }
  // ログインしたときの身分証明は、SDKが探す。続けて何十回も頼むので、混んでいると言われたら、長めに待ち直す。
  if (options.provider === 'signed-in') {
    return new Anthropic({ baseURL: ANTHROPIC, maxRetries: 6 }).messages;
  }
  const { organizationId, federationRuleId, serviceAccountId, workspaceId } = options;
  const account = new GoogleAuth(client && { authClient: client.authClient });
  const send = client?.fetch ?? fetch;
  return new Anthropic({
    baseURL: ANTHROPIC,
    maxRetries: client?.maxRetries ?? 2,
    fetch: send,
    // 1時間で切れる身分証明を、10分ほどで切れる通行証に替える。切れる前に、SDKが取り直す。
    credentials: oidcFederationProvider({
      identityTokenProvider: async () => {
        const { idTokenProvider } = await account.getIdTokenClient(ANTHROPIC);
        return idTokenProvider.fetchIdToken(ANTHROPIC);
      },
      organizationId,
      federationRuleId,
      serviceAccountId,
      workspaceId,
      baseURL: ANTHROPIC,
      fetch: send,
    }),
  }).messages;
}

function toWebTools({
  webSearch,
  webReading,
}: {
  [Key in 'webSearch' | 'webReading']: StartOptions[Key] | undefined;
}): ToolUnion[] {
  const tools: ToolUnion[] = [];
  if (webSearch) {
    tools.push({
      // コードを書いて結果を絞る新しい版は、Google Cloudでは使えない。
      type: 'web_search_20250305',
      name: 'web_search',
      // やり取りの全体での数。道具の結果を返して続けた回も、同じ番のうちとして、前の回から続けて数えられる。
      // 途中で書き換えると、前の回の考えた跡と合わなくなって断られるので、始めに渡したままにする。
      max_uses: webSearch.maxUses,
      user_location: { type: 'approximate', timezone: webSearch.timeZone },
    });
  }
  if (webReading) {
    const { permit, maxUses, maxTokens } = webReading;
    const only = (name: string) => ({
      type: 'only' as const,
      tools: [{ type: 'tool_reference' as const, name }],
    });
    tools.push(toToolParam(permit), {
      type: 'web_fetch_20250910',
      name: 'web_fetch',
      max_uses: maxUses,
      max_content_tokens: maxTokens,
      citations: { enabled: true },
      // 開けるURLを、検索で見つかったものと、permitの答えに書いたものだけにする。
      // 何も指定しないと、ほかの道具の答えに出たURLも開ける。AIが書いた文字をそのまま返す道具があると、
      // ノートの中身を載せたURLを、AIが自分で作って開けてしまう。
      url_sources: {
        user_input: { type: 'none' },
        client_tool_results: only(permit.name),
        server_tool_results: webSearch ? only('web_search') : { type: 'none' },
      },
    });
  }
  return tools;
}

/** 最初の頼みと、いちばん新しい結果の終わりに印を付ける。Webの結果には、印が1つでもあれば自動で付く。 */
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

interface Article {
  url: string;
  title: string | null;
  tokens: number;
}

/** 読めなかったことは、AIにはもう伝わっている。 */
function readArticle(result: WebFetchToolResultBlock['content'], limit: number): Article | null {
  if (result.type === 'web_fetch_tool_result_error') {
    log.info({ code: result.error_code }, '記事を読めませんでした');
    return null;
  }
  const { title, source } = result.content;
  // 文章は上限で切れて届く。PDFは切れないので、大きさから見積もる（500KBで、およそ12万トークン）。
  const tokens =
    source.type === 'text'
      ? Math.min(source.data.length, limit)
      : Math.ceil(source.data.length / 5);
  return { url: result.url, title, tokens };
}

/** 文章のもとになったページ。記事のほうは、何番目に読んだものかで届く。 */
function sourceOf(
  citation: TextCitation,
  articles: readonly Article[],
): { url: string; title: string | null } | null {
  if (citation.type === 'web_search_result_location') {
    return { url: citation.url, title: citation.title };
  }
  if (!('document_index' in citation)) return null;
  // 番号で見つからなくても、出典なしにはしない。
  const article = articles[citation.document_index] ?? articles.at(-1);
  return article ? { url: article.url, title: article.title } : null;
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
  const status = statusOf(error);
  const isBusy = status === null || status === 429 || (status !== undefined && status >= 500);
  return new ModelError(isBusy ? 'busy' : 'unavailable', error);
}

/** 届かなかったときは、番号がない（null）。 */
function statusOf(error: unknown): number | null | undefined {
  if (error instanceof APIError) return error.status ?? null;
  return error instanceof WorkloadIdentityError ? error.statusCode : undefined;
}
