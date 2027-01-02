import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { OAuth2Client } from 'google-auth-library';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClaude } from '../src/ai/claude.ts';
import { ModelError, type ModelEvent, type Turn } from '../src/ai/model.ts';
import { costOf, priceOf } from '../src/ai/pricing.ts';
import { TOOLS } from '../src/ai/prompt.ts';
import { createQueue } from '../src/ai/queue.ts';
import { parseServerEnv, parseWorkerEnv } from '../src/env.ts';

/** 外側との約束。本物にはつながず、送る中身と、届く形の読み方を確かめる。 */

type Block =
  | { type: 'text'; text: string[]; citations?: object[] }
  | { type: 'thinking'; signature: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'server_tool_use'; id: string; name: string; input: unknown }
  | { type: 'web_search_tool_result'; tool_use_id: string; content: unknown }
  | { type: 'web_fetch_tool_result'; tool_use_id: string; content: unknown };

function* streamOf(blocks: Block[], stopReason: string): Generator<string> {
  const event = (type: string, data: object) =>
    `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const usage = { input_tokens: 1200, cache_read_input_tokens: 300, output_tokens: 1 };
  yield event('message_start', {
    message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], usage },
  });
  for (const [index, block] of blocks.entries()) {
    if (block.type === 'text') {
      yield event('content_block_start', { index, content_block: { type: 'text', text: '' } });
      for (const text of block.text) {
        yield event('content_block_delta', { index, delta: { type: 'text_delta', text } });
      }
      for (const citation of block.citations ?? []) {
        yield event('content_block_delta', { index, delta: { type: 'citations_delta', citation } });
      }
    } else if (block.type === 'thinking') {
      const start = { type: 'thinking', thinking: '', signature: '' };
      yield event('content_block_start', { index, content_block: start });
      const delta = { type: 'signature_delta', signature: block.signature };
      yield event('content_block_delta', { index, delta });
    } else if (block.type === 'web_search_tool_result' || block.type === 'web_fetch_tool_result') {
      yield event('content_block_start', { index, content_block: block });
    } else {
      const { type, id, name } = block;
      const start = { type, id, name, input: {} };
      yield event('content_block_start', { index, content_block: start });
      const delta = { type: 'input_json_delta', partial_json: JSON.stringify(block.input) };
      yield event('content_block_delta', { index, delta });
    }
    yield event('content_block_stop', { index });
  }
  const searches = blocks.filter(
    (block) => block.type === 'server_tool_use' && block.name === 'web_search',
  ).length;
  yield event('message_delta', {
    delta: { stop_reason: stopReason },
    usage: {
      output_tokens: 42,
      ...(searches ? { server_tool_use: { web_search_requests: searches } } : {}),
    },
  });
  yield event('message_stop', {});
}

/** 頼みごとの最初の一通。次の回で安く読み直すための印が付く。 */
const asked = (text: string) => ({
  role: 'user',
  content: [{ type: 'text', text, cache_control: { type: 'ephemeral' } }],
});

const USAGE = { input: 1200, cacheWrite: 0, cacheRead: 300, output: 0, searches: 0 };

/** Cloud Runの中で渡される、サービスアカウントの代わり。 */
const account = new OAuth2Client();
account.setCredentials({ access_token: 'token', expiry_date: Date.now() + 3_600_000 });
const identity = { fetchIdToken: async (audience: string) => `${audience}あての身分証明` };

describe('Claude', () => {
  let server: Server;
  let requests: {
    url: string;
    headers: IncomingMessage['headers'];
    body: Record<string, unknown>;
  }[];
  let replies: (number | [Block[], string])[];
  let exchanges: Record<string, unknown>[];
  let exchangeStatus: number;
  let urls: string[];
  let client: { fetch: typeof fetch; authClient: OAuth2Client; maxRetries: number };

  beforeEach(async () => {
    requests = [];
    replies = [];
    exchanges = [];
    exchangeStatus = 200;
    urls = [];
    server = createServer(async (request, response) => {
      let text = '';
      for await (const chunk of request) text += chunk;
      const url = urls.at(-1) ?? '';
      if (url.endsWith('/oauth/token')) {
        exchanges.push({ url, ...JSON.parse(text) });
        response.writeHead(exchangeStatus, { 'Content-Type': 'application/json' });
        response.end(
          JSON.stringify({ access_token: 'pass', token_type: 'Bearer', expires_in: 600 }),
        );
        return;
      }
      requests.push({ url, headers: request.headers, body: JSON.parse(text) });
      const reply = replies.shift() ?? 500;
      if (typeof reply === 'number') {
        response.writeHead(reply, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ type: 'error', error: { type: 'x', message: 'だめ' } }));
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const part of streamOf(...reply)) response.write(part);
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    client = {
      authClient: Object.assign(account, identity),
      maxRetries: 0,
      // 本物に送るはずのURLを控えて、代役に送る。
      fetch: (input, init) => {
        urls.push(String(input));
        return fetch(local, init);
      },
    };
  });
  afterEach(() => new Promise((resolve) => server.close(resolve)));

  const claude = (options: { model?: string; location?: string } = {}) =>
    createClaude({
      provider: 'google-cloud',
      model: 'claude-sonnet-5-6',
      projectId: 'my-project',
      location: 'global',
      client,
      ...options,
    });
  const turn = (change: Partial<Turn> = {}): Turn => ({
    results: [],
    mayUseTools: true,
    maxTokens: 8_000,
    signal: new AbortController().signal,
    ...change,
  });
  async function collect(events: AsyncIterable<ModelEvent>): Promise<ModelEvent[]> {
    const all: ModelEvent[] = [];
    for await (const event of events) all.push(event);
    return all;
  }

  it('道具がなければ、道具の使い方も渡さない', async () => {
    replies = [[[{ type: 'text', text: ['案'] }], 'end_turn']];
    const conversation = claude().start({ system: '決まり', prompt: '質問', tools: [] });
    await collect(conversation.next(turn({ mayUseTools: false })));
    expect(requests[0]?.body).not.toHaveProperty('tools');
    expect(requests[0]?.body).not.toHaveProperty('tool_choice');
  });

  it('届いた文字を順に渡し、調べた結果を付けて続きを頼む', async () => {
    const thinking: Block = { type: 'thinking', signature: 'しるし' };
    const search: Block = {
      type: 'tool_use',
      id: 'call-1',
      name: 'search_notes',
      input: { query: '猫' },
    };
    replies = [
      [[thinking, search], 'tool_use'],
      [[{ type: 'text', text: ['ね', 'こ'] }], 'end_turn'],
    ];
    const conversation = claude().start({ system: '決まり', prompt: '質問', tools: TOOLS });
    expect(await collect(conversation.next(turn()))).toEqual([
      { type: 'usage', usage: { ...USAGE, output: 1 } },
      { type: 'usage', usage: { ...USAGE, output: 42 } },
      {
        type: 'end',
        reason: 'tools',
        calls: [{ id: 'call-1', name: 'search_notes', input: { query: '猫' } }],
      },
    ]);
    const results = [{ id: 'call-1', text: '[[猫]]' }];
    const events = await collect(conversation.next(turn({ results, mayUseTools: false })));
    expect(events.filter((event) => event.type === 'text')).toEqual([
      { type: 'text', text: 'ね' },
      { type: 'text', text: 'こ' },
    ]);
    expect(events.at(-1)).toEqual({ type: 'end', reason: 'done', calls: [] });

    const [first, second] = requests;
    expect(first?.url).toBe(
      'https://aiplatform.googleapis.com/v1/projects/my-project/locations/global/publishers/anthropic/models/claude-sonnet-5-6:streamRawPredict',
    );
    expect(first?.headers.authorization).toBe('Bearer token');
    expect(first?.body).toMatchObject({
      max_tokens: 8_000,
      system: '決まり',
      stream: true,
      thinking: { type: 'adaptive' },
      tool_choice: { type: 'auto' },
      messages: [asked('質問')],
    });
    // 今のモデルが受け付けない指定を、うっかり足さない。
    for (const key of ['temperature', 'top_p', 'top_k', 'model']) {
      expect(first?.body).not.toHaveProperty(key);
    }
    expect(second?.body).toMatchObject({
      tool_choice: { type: 'none' },
      messages: [
        asked('質問'),
        {
          role: 'assistant',
          content: [{ type: 'thinking', thinking: '', signature: 'しるし' }, search],
        },
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'call-1',
              content: [{ type: 'text', text: '[[猫]]' }],
              cache_control: { type: 'ephemeral' },
            },
          ],
        },
      ],
    });
    // それより前の部分が変わると、続きを断られる。
    expect(second?.body.tools).toEqual(first?.body.tools);
    expect(second?.body.system).toEqual(first?.body.system);
  });

  it('Webを検索し、見つかったURLを渡し、届いたままの結果で続きを頼む', async () => {
    const found = [
      {
        type: 'web_search_result',
        url: 'https://example.com/a',
        title: 'A',
        encrypted_content: 'x'.repeat(400),
        page_age: null,
      },
      {
        type: 'web_search_result',
        url: 'https://example.com/b',
        title: 'B',
        encrypted_content: 'y'.repeat(400),
        page_age: null,
      },
    ];
    const search: Block = {
      type: 'server_tool_use',
      id: 'srv-1',
      name: 'web_search',
      input: { query: '猫' },
    };
    const result: Block = { type: 'web_search_tool_result', tool_use_id: 'srv-1', content: found };
    const citation = {
      type: 'web_search_result_location',
      url: 'https://example.com/a',
      title: 'A',
      cited_text: '猫は',
      encrypted_index: 'z',
    };
    const failed: Block = {
      type: 'web_search_tool_result',
      tool_use_id: 'srv-1',
      content: { type: 'web_search_tool_result_error', error_code: 'too_many_requests' },
    };
    replies = [
      [[search, result], 'pause_turn'],
      [[search, failed, { type: 'text', text: ['おわり'], citations: [citation] }], 'end_turn'],
    ];
    const webSearch = { maxUses: 3, timeZone: 'Asia/Tokyo' };
    const conversation = claude().start({ system: '', prompt: 'あ', tools: TOOLS, webSearch });
    const first = await collect(conversation.next(turn()));
    expect(first).toEqual([
      { type: 'usage', usage: { ...USAGE, output: 1 } },
      { type: 'found', urls: ['https://example.com/a', 'https://example.com/b'], tokens: 200 },
      { type: 'usage', usage: { ...USAGE, output: 42, searches: 1 } },
      { type: 'end', reason: 'paused', calls: [] },
    ]);
    const second = await collect(conversation.next(turn()));
    expect(second).toContainEqual({ type: 'found', urls: [], tokens: 0 });
    expect(second).toContainEqual({ type: 'cited', url: 'https://example.com/a', title: 'A' });
    expect(second.at(-1)).toEqual({ type: 'end', reason: 'done', calls: [] });

    const { tools } = requests[0]?.body ?? {};
    expect(Array.isArray(tools) && tools.at(-1)).toEqual({
      type: 'web_search_20250305',
      name: 'web_search',
      max_uses: 3,
      user_location: { type: 'approximate', timezone: 'Asia/Tokyo' },
    });
    expect(requests[1]?.body.messages).toEqual([
      asked('あ'),
      { role: 'assistant', content: [search, result] },
    ]);
  });

  it('道具を何度使っても、安く読み直すための印は、最初といちばん新しい結果だけに付ける', async () => {
    // 印は1回に4つまで。前の回の分を残すと、5回目の道具で断られる。
    const call: Block = { type: 'tool_use', id: 'call', name: 'search_notes', input: {} };
    replies = Array.from({ length: 6 }, () => [[call], 'tool_use']);
    const conversation = claude().start({ system: '', prompt: 'あ', tools: TOOLS });
    await collect(conversation.next(turn()));
    for (const text of ['1', '2', '3', '4', '5']) {
      await collect(conversation.next(turn({ results: [{ id: 'call', text }] })));
    }
    const marks = requests.map(({ body }) => JSON.stringify(body).split('"cache_control"').length);
    expect(marks.map((parts) => parts - 1)).toEqual([1, 2, 2, 2, 2, 2]);
    expect(requests.at(-1)?.body.messages).toHaveProperty('10.content.0.cache_control');
  });

  it('組織の決まりで検索を断られたら、検索なしで答える', async () => {
    const webSearch = { maxUses: 3, timeZone: 'Asia/Tokyo' };
    const text: Block = { type: 'text', text: ['はい'] };
    for (const refusal of [400, 403]) {
      requests = [];
      replies = [refusal, [[text], 'pause_turn'], [[text], 'end_turn']];
      const conversation = claude().start({ system: '', prompt: 'あ', tools: TOOLS, webSearch });
      const events = await collect(conversation.next(turn()));
      expect(events).toContainEqual({ type: 'text', text: 'はい' });
      await collect(conversation.next(turn()));
      const names = requests.map(({ body }) => JSON.stringify(body.tools).includes('web_search'));
      expect(names).toEqual([true, false, false]);
    }
    // 混んでいるときと、検索を頼んでいないときは、言い直さない。
    for (const [reply, options] of [
      [429, { webSearch }],
      [400, {}],
    ] as const) {
      requests = [];
      replies = [reply];
      const conversation = claude().start({ system: '', prompt: 'あ', tools: TOOLS, ...options });
      await expect(collect(conversation.next(turn()))).rejects.toThrow(ModelError);
      expect(requests).toHaveLength(1);
    }
  });

  describe('Anthropicと直接つなぐとき', () => {
    const direct = (location = 'global') =>
      createClaude({
        provider: 'anthropic',
        model: 'claude-sonnet-5-6',
        organizationId: 'org',
        federationRuleId: 'fdrl_1',
        serviceAccountId: 'svac_1',
        workspaceId: 'wrkspc_1',
        location,
        client,
      });
    const permit = { name: 'allow_url', description: '許す', input: { url: 'URL' } };
    const webReading = { maxUses: 2, maxTokens: 20_000, permit };
    const webSearch = { maxUses: 3, timeZone: 'Asia/Tokyo' };
    const ask = { system: '', prompt: 'あ', tools: TOOLS, webSearch, webReading };
    const done: [Block[], string] = [[{ type: 'text', text: ['はい'] }], 'end_turn'];
    const toolsOf = (body: Record<string, unknown> | undefined) =>
      Array.isArray(body?.tools) ? body.tools : [];

    it('鍵を持たずに名乗り、開けるURLを絞って記事を読ませる', async () => {
      replies = [done, done];
      const model = direct();
      expect(model.canReadArticles).toBe(true);
      await collect(model.start(ask).next(turn()));
      await collect(model.start(ask).next(turn()));
      // 身分証明を通行証に替えるのは、切れるまでに1回だけ。
      expect(exchanges).toEqual([
        {
          url: 'https://api.anthropic.com/v1/oauth/token',
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion: 'https://api.anthropic.comあての身分証明',
          organization_id: 'org',
          federation_rule_id: 'fdrl_1',
          service_account_id: 'svac_1',
          workspace_id: 'wrkspc_1',
        },
      ]);
      const [request] = requests;
      expect(request?.url).toBe('https://api.anthropic.com/v1/messages');
      expect(request?.headers.authorization).toBe('Bearer pass');
      expect(request?.headers).not.toHaveProperty('x-api-key');
      expect(request?.body).toMatchObject({
        model: 'claude-sonnet-5-6',
        stream: true,
        inference_geo: 'global',
      });
      const tools = toolsOf(request?.body);
      expect(tools.map((tool) => tool.name)).toEqual([
        ...TOOLS.map((tool) => tool.name),
        'web_search',
        'allow_url',
        'web_fetch',
      ]);
      // どれか1つでも抜けると、AIが組み立てたURLを開けてしまう。
      const only = (name: string) => ({
        type: 'only',
        tools: [{ type: 'tool_reference', name }],
      });
      expect(tools.at(-1)).toEqual({
        type: 'web_fetch_20250910',
        name: 'web_fetch',
        max_uses: 2,
        max_content_tokens: 20_000,
        citations: { enabled: true },
        url_sources: {
          user_input: { type: 'none' },
          client_tool_results: only('allow_url'),
          server_tool_results: only('web_search'),
        },
      });
    });

    it('地域を米国に限れる', async () => {
      replies = [done];
      await collect(direct('us').start(ask).next(turn()));
      expect(requests[0]?.body.inference_geo).toBe('us');
    });

    it('読んだ記事と、読めなかった記事と、出典の番号を読み取る', async () => {
      const fetching = (id: string, url: string): Block => ({
        type: 'server_tool_use',
        id,
        name: 'web_fetch',
        input: { url },
      });
      const fetched = (id: string, url: string, source: object): Block => ({
        type: 'web_fetch_tool_result',
        tool_use_id: id,
        content: {
          type: 'web_fetch_result',
          url,
          retrieved_at: null,
          content: { type: 'document', title: `題名${id}`, source, citations: { enabled: true } },
        },
      });
      const [a, b] = ['https://example.com/a', 'https://example.com/b.pdf'];
      const refused: Block = {
        type: 'web_fetch_tool_result',
        tool_use_id: '2',
        content: { type: 'web_fetch_tool_result_error', error_code: 'url_not_accessible' },
      };
      const cites = (index: number) => ({
        type: 'char_location',
        document_index: index,
        document_title: null,
        cited_text: 'あ',
        start_char_index: 0,
        end_char_index: 1,
        file_id: null,
      });
      replies = [
        [
          [
            fetching('1', a),
            fetched('1', a, { type: 'text', media_type: 'text/plain', data: 'あ'.repeat(500) }),
            fetching('2', a),
            refused,
            fetching('3', b),
            fetched('3', b, {
              type: 'base64',
              media_type: 'application/pdf',
              data: 'x'.repeat(500_000),
            }),
            { type: 'text', text: ['はい'], citations: [cites(1), cites(0)] },
          ],
          'end_turn',
        ],
      ];
      const events = await collect(direct().start(ask).next(turn()));
      expect(events.filter(({ type }) => type === 'read' || type === 'cited')).toEqual([
        { type: 'read', url: a, tokens: 500 },
        { type: 'read', url: null, tokens: 0 },
        // PDFには、読む量の上限が効かない。
        { type: 'read', url: b, tokens: 100_000 },
        { type: 'cited', url: b, title: '題名3' },
        { type: 'cited', url: a, title: '題名1' },
      ]);
    });

    it('Webを断られたら、検索も記事を読む道具も外して答える', async () => {
      replies = [403, done];
      const events = await collect(direct().start(ask).next(turn()));
      expect(events).toContainEqual({ type: 'text', text: 'はい' });
      expect(toolsOf(requests[1]?.body)).toHaveLength(TOOLS.length);
    });

    it('名乗れないときも、待てば通る失敗と、設定の失敗を分ける', async () => {
      const problems = [];
      for (exchangeStatus of [401, 503]) {
        const failing = collect(direct().start(ask).next(turn()));
        problems.push(await failing.catch((error: ModelError) => error.problem));
      }
      expect(problems).toEqual(['unavailable', 'busy']);
      expect(requests).toEqual([]);
    });

    it('Google Cloudでは、記事を読む道具を渡さない', async () => {
      replies = [done];
      const model = claude();
      expect(model.canReadArticles).toBe(false);
      await collect(model.start(ask).next(turn()));
      expect(toolsOf(requests[0]?.body).map((tool) => tool.name)).not.toContain('web_fetch');
    });
  });

  it('終わり方を見分ける', async () => {
    const reasons = ['refusal', 'max_tokens', 'model_context_window_exceeded', 'end_turn'];
    replies = reasons.map((reason) => [[{ type: 'text', text: ['あ'] }], reason]);
    const ends = [];
    for (const _ of reasons) {
      const conversation = claude().start({ system: '', prompt: 'あ', tools: [] });
      ends.push((await collect(conversation.next(turn()))).at(-1));
    }
    expect(ends.map((end) => end?.type === 'end' && end.reason)).toEqual([
      'refused',
      'too_long',
      'too_long',
      'done',
    ]);
  });

  it('待てば通る失敗と、設定の失敗を分ける', async () => {
    replies = [429, 529, 503, 403, 404, 400];
    const problems = [];
    for (const _ of [...replies]) {
      const conversation = claude().start({ system: '', prompt: 'あ', tools: [] });
      const error = await collect(conversation.next(turn())).catch((reason: unknown) => reason);
      problems.push(error instanceof ModelError && error.problem);
    }
    expect(problems).toEqual(['busy', 'busy', 'busy', 'unavailable', 'unavailable', 'unavailable']);
  });

  it('料金のわからないモデルでは、始めない', () => {
    expect(() => claude({ model: 'claude-unknown' })).toThrow('料金がわかりません');
    const usage = { ...USAGE, input: 1_000_000, cacheRead: 0, output: 100_000 };
    expect(costOf(usage, priceOf('claude-sonnet-5-6', 'global'))).toBe(3_000_000);
    expect(costOf(usage, priceOf('claude-sonnet-5-6', 'us'))).toBe(3_300_000);
    // 検索は1,000回で10ドル。地域を選んでも、割増にはならない。
    const searches = { ...USAGE, input: 0, cacheRead: 0, searches: 3 };
    expect(costOf(searches, priceOf('claude-sonnet-5-6', 'us'))).toBe(30_000);
    // 長い文章を渡した回だけ、料金が上がるモデルがある。安く読み直した分も、長さに入る。
    const short = { ...USAGE, input: 10_000, cacheWrite: 0, cacheRead: 90_000, output: 1_000 };
    expect(costOf(short, priceOf('claude-haiku-5-5', 'global'))).toBe(2_400);
    const long = { ...short, cacheRead: 91_000, searches: 1 };
    expect(costOf(long, priceOf('claude-haiku-5-5', 'global'))).toBe(2_410 * 5 + 10_000);
  });
});

describe('仕事の渡し方', () => {
  const BASE = {
    AUTH_PROJECT_ID: 'p',
    AUTH_API_KEY: 'k',
    AUTH_DOMAIN: 'd',
    SYNC_URL: 'wss://example.com/sync',
  };
  const QUEUE = 'projects/p/locations/asia-northeast1/queues/brainoid-notes-ai';
  const AGENT_QUEUE = 'projects/p/locations/asia-northeast1/queues/brainoid-notes-agents';
  const RUN = '0190b6a0-0000-7000-8000-000000000001';

  it('Cloud Tasksに、workerだけが受け付ける形で入れる', async () => {
    const env = parseServerEnv({
      ...BASE,
      WORKER_URL: 'https://worker.example.run.app',
      TASK_QUEUE: QUEUE,
      AGENT_TASK_QUEUE: AGENT_QUEUE,
      TASK_ACCOUNT: 'tasks@p.iam.gserviceaccount.com',
    });
    const sent: unknown[] = [];
    const request = async (options: unknown) => void sent.push(options);
    const enqueue = createQueue(env, { request } as never);
    await enqueue?.({ id: RUN, question: 'しるし' });
    // エージェントの仕事が並んでいても、質問への返事は待たせない。
    await enqueue?.({ id: RUN, question: '' });
    expect(sent[1]).toMatchObject({
      url: `https://cloudtasks.googleapis.com/v2/${AGENT_QUEUE}/tasks`,
      data: { task: { name: `${AGENT_QUEUE}/tasks/${RUN}` } },
    });
    expect(sent.slice(0, 1)).toEqual([
      expect.objectContaining({
        url: `https://cloudtasks.googleapis.com/v2/${QUEUE}/tasks`,
        method: 'POST',
        data: {
          task: {
            name: `${QUEUE}/tasks/${RUN}`,
            dispatchDeadline: '600s',
            httpRequest: {
              url: `https://worker.example.run.app/runs/${RUN}`,
              httpMethod: 'POST',
              oidcToken: {
                serviceAccountEmail: 'tasks@p.iam.gserviceaccount.com',
                audience: 'https://worker.example.run.app',
              },
            },
          },
        },
      }),
    ]);
  });

  it('設定がなければAIは使えず、半端な設定では起動しない', () => {
    expect(createQueue(parseServerEnv(BASE))).toBeNull();
    expect(createQueue(parseServerEnv({ ...BASE, WORKER_URL: '' }))).toBeNull();
    expect(() => parseServerEnv({ ...BASE, TASK_QUEUE: QUEUE })).toThrow('TASK_ACCOUNT');
    expect(() => parseWorkerEnv({ AI_PROVIDER: 'google-cloud' })).toThrow('AI_PROJECT_ID');
    expect(() => parseWorkerEnv({ NODE_ENV: 'production' })).toThrow('代役');
    const direct = {
      AI_PROVIDER: 'anthropic',
      ANTHROPIC_ORGANIZATION_ID: 'org',
      ANTHROPIC_FEDERATION_RULE_ID: 'fdrl_1',
      ANTHROPIC_SERVICE_ACCOUNT_ID: 'svac_1',
      ANTHROPIC_WORKSPACE_ID: 'wrkspc_1',
    };
    expect(parseWorkerEnv(direct).AI_PROVIDER).toBe('anthropic');
    expect(() => parseWorkerEnv({ ...direct, AI_LOCATION: 'eu' })).toThrow('AI_LOCATION');
    expect(() => parseWorkerEnv({ ...direct, ANTHROPIC_WORKSPACE_ID: '' })).toThrow(
      /^ANTHROPIC_WORKSPACE_ID に/,
    );
  });
});
