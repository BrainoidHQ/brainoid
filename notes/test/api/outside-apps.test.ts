import type {
  ConnectionList,
  ConnectionPreview,
  ConnectionReply,
} from '@brainoid/account-contract';
import type { CreatedInvite, ProjectConnection, ProjectSummary } from '@brainoid/notes-contract';
import type { Me } from '@brainoid/shared-contract';
import {
  Client,
  type OAuthClientProvider,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from '@modelcontextprotocol/client';
import { beforeEach, describe, expect, it } from 'vitest';
import { purgeExpired } from '../../../app/src/parts/purging.ts';
import {
  allow,
  CLAUDE,
  CLAUDE_CALLBACK,
  connect,
  exchange,
  knock,
  listConnections,
  MCP,
  openClient,
  post,
  refresh,
  requestOf,
  use,
} from '../../../app/test/outside-tools.ts';
import {
  alice,
  bob,
  call,
  createBlankProject,
  database,
  descriptions,
  expectError,
  manage,
  ok,
  type Person,
  rawRequest,
  startApi,
  URLS,
  useApi,
} from '../../../app/test/setup.ts';

useApi();

let notes: ProjectSummary;
beforeEach(async () => {
  await ok(call<Me>(alice, 'POST', '/session'));
  notes = await createBlankProject(alice, 'Notes');
});

async function invite(who: Person, project = notes): Promise<void> {
  const { token } = await ok(
    call<CreatedInvite>(alice, 'POST', `/projects/${project.slug}/invites`),
  );
  await ok(call(who, 'POST', '/invites/accept', { token }));
}
const change = (project: ProjectSummary, changes: Record<string, unknown>) =>
  ok(call<ProjectSummary>(alice, 'PATCH', `/projects/${project.slug}`, changes));
const preview = (who: Person | null, request = requestOf()) =>
  call<ConnectionPreview>(who, 'POST', '/account/connections/preview', { request });
const statusOf = async (token: string) => {
  const { status, headers } = await knock(token);
  // ノートの文章を、途中の機械に残させない。
  expect(headers.get('Cache-Control')).toBe('no-store');
  return status;
};
const shown = async (token: string) =>
  (await use(token, 'list_projects')).projects.map((one: { name: string }) => one.name);
const age = (table: string, column: string, interval: string) =>
  database.pool.query(`update account.${table} set ${column} = ${column} - interval '${interval}'`);

describe('つなぎ方の説明', () => {
  it('鍵がなければ断り、許可をもらう場所を教える', async () => {
    const response = await knock(null);
    expect(response.status).toBe(401);
    const where = `${URLS.notes}/.well-known/oauth-protected-resource/mcp`;
    expect(response.headers.get('WWW-Authenticate')).toBe(
      `Bearer resource_metadata="${where}", scope="notes:read"`,
    );
    expect(await (await rawRequest(where)).json()).toMatchObject({
      resource: MCP,
      authorization_servers: [URLS.account],
    });
    const server = `${URLS.account}/.well-known/oauth-authorization-server`;
    expect(await (await rawRequest(server)).json()).toMatchObject({
      issuer: URLS.account,
      authorization_endpoint: `${URLS.account}/connect`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
    });
  });

  it('ほかの製品のアドレスでは答えない。知らない場所を聞かれても、画面は返さない', async () => {
    for (const url of [
      `${URLS.account}/mcp`,
      `${URLS.account}/.well-known/oauth-protected-resource`,
      `${URLS.notes}/.well-known/oauth-authorization-server`,
      `${URLS.notes}/.well-known/openid-configuration`,
      `${URLS.notes}/api/oauth/token`,
    ]) {
      const response = await rawRequest(url, { method: url.endsWith('token') ? 'POST' : 'GET' });
      expect(response.status, url).toBe(404);
      expect(response.headers.get('Content-Type')).toContain('application/json');
    }
  });
});

describe('許可の画面', () => {
  it('どのアプリかと、選べるプロジェクトを見せる', async () => {
    await createBlankProject(alice, 'Diary');
    await invite(bob);
    await change(notes, { ai: false });
    const { app, projects } = await ok(preview(alice));
    expect(app).toEqual({ name: 'Claude', host: 'claude.ai', company: 'Anthropic' });
    expect(projects).toMatchObject([
      { name: 'Notes', isShared: true, blocked: 'ai_off' },
      { name: 'Diary', isShared: false, blocked: null },
    ]);
  });

  it('ログインしていない人と、登録していない人には見せない', async () => {
    await expectError(preview(null), 401, 'unauthenticated');
    await expectError(preview(bob), 403, 'invite_required');
  });

  it('おかしな頼みは、アプリへ戻さずに断る', async () => {
    const evil = 'https://evil.example/callback';
    descriptions.set('https://evil.example/app.json', {
      client_id: CLAUDE,
      redirect_uris: [evil],
    });
    for (const changes of [
      { client_id: undefined },
      { client_id: 'https://unknown.example/app.json' },
      // ほかのアプリの説明を、自分のサイトに置いた。
      { client_id: 'https://evil.example/app.json', redirect_uri: evil },
      { redirect_uri: evil },
      { redirect_uri: `${CLAUDE_CALLBACK}/other` },
      { redirect_uri: undefined },
      { response_type: 'token' },
      { code_challenge: undefined },
      { code_challenge_method: 'plain' },
      { resource: 'https://other.example/mcp' },
    ]) {
      const request = requestOf(changes);
      await expectError(preview(alice, request), 400, 'bad_request');
      const body = { request, projectIds: [notes.id] };
      await expectError(call(alice, 'POST', '/account/connections', body), 400, 'bad_request');
    }
  });

  it('知らないアプリは、名乗った名前と、戻る場所を見せる', async () => {
    const register = (body: unknown) =>
      rawRequest(`${URLS.account}/api/oauth/register`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
    const callback = 'https://agent.example:8443/callback?from=brainoid';
    const response = await register({
      client_name: ' Claude\u202e \n(公式) ',
      redirect_uris: [callback, 'myapp://callback', 'http://agent.example/callback'],
      token_endpoint_auth_method: 'client_secret_basic',
    });
    expect(response.status).toBe(201);
    const client = (await response.json()) as { client_id: string };
    expect(client).toMatchObject({
      redirect_uris: [callback],
      token_endpoint_auth_method: 'none',
    });
    const request = requestOf({ client_id: client.client_id, redirect_uri: callback });
    expect((await ok(preview(alice, request))).app).toEqual({
      name: 'Claude (公式)',
      host: 'agent.example:8443',
      company: null,
    });
    const code = await allow(alice, [notes], request);
    const facts = { client_id: client.client_id, redirect_uri: callback };
    expect((await exchange(code, facts)).status).toBe(200);

    for (const body of [null, {}, { redirect_uris: ['myapp://callback'] }]) {
      expect((await register(body)).status).toBe(400);
    }
  });

  it('パソコンの中のアプリは、ポートだけが違ってもよい', async () => {
    const id = 'https://claude.ai/oauth/test-code';
    descriptions.set(id, {
      client_id: id,
      client_name: 'Claude Code',
      redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
    });
    const ask = (redirect_uri: string) =>
      preview(alice, requestOf({ client_id: id, redirect_uri }));
    expect((await ok(ask('http://localhost:53211/callback'))).app).toEqual({
      name: 'Claude Code',
      host: null,
      company: null,
    });
    await expectError(ask('http://localhost:53211/other'), 400, 'bad_request');
    await expectError(ask('http://localhost.evil.example:53211/callback'), 400, 'bad_request');
  });

  it('断ると、そのことだけを伝えてアプリへ戻る', async () => {
    const { to } = await ok(
      call<ConnectionReply>(alice, 'POST', '/account/connections/refusal', {
        request: requestOf(),
      }),
    );
    const { origin, pathname, searchParams } = new URL(to);
    expect(origin + pathname).toBe(CLAUDE_CALLBACK);
    expect(Object.fromEntries(searchParams)).toEqual({
      error: 'access_denied',
      state: 'state-1',
      iss: URLS.account,
    });
    expect((await listConnections(alice)).connections).toEqual([]);
  });

  it('見せるプロジェクトは、自分がつなげるものから、1つは選ぶ', async () => {
    await invite(bob);
    const other = await createBlankProject(alice, 'Diary');
    const choose = (who: Person, projectIds: string[]) =>
      call(who, 'POST', '/account/connections', { request: requestOf(), projectIds });
    await expectError(choose(alice, []), 400, 'bad_request');
    // 参加していないプロジェクトも、所有者だけがつなげるプロジェクトも、選べない。
    await expectError(choose(bob, [other.id]), 403, 'forbidden');
    await expectError(choose(bob, [notes.id]), 403, 'forbidden');
    await change(notes, { ai: false });
    await expectError(choose(alice, [notes.id]), 403, 'forbidden');
    expect((await listConnections(bob)).connections).toEqual([]);
  });
});

describe('鍵のやりとり', () => {
  it('引換券は、頼んだアプリが、1回だけ使える', async () => {
    const code = await allow(alice, [notes]);
    // アプリがまだ受け取っていないものは、つないでいるアプリとして見せない。
    expect((await listConnections(alice)).connections).toEqual([]);
    const { status, body } = await exchange(code);
    expect(status).toBe(200);
    expect(body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'notes:read' });
    expect(await statusOf(body.access_token)).toBe(200);
    // 2回使われたら、どちらかは盗んだもの。つながりごと切る。
    expect((await exchange(code)).body.error).toBe('invalid_grant');
    expect(await statusOf(body.access_token)).toBe(401);
    expect((await listConnections(alice)).connections).toEqual([]);
  });

  it('引換券を拾っただけの人は、使えない', async () => {
    for (const changes of [
      { code_verifier: 'w'.repeat(43) },
      { code_verifier: '' },
      { client_id: 'https://other.example/app.json' },
      { redirect_uri: 'https://other.example/callback' },
    ] as Record<string, string>[]) {
      const code = await allow(alice, [notes]);
      expect((await exchange(code, changes)).body.error).toBe('invalid_grant');
      expect((await exchange(code)).body.error).toBe('invalid_grant');
    }
    const late = await allow(alice, [notes]);
    await age('connection_codes', 'expires_at', '2 minutes');
    expect((await exchange(late)).body.error).toBe('invalid_grant');
    expect((await exchange('unknown')).body.error).toBe('invalid_grant');
    expect((await post('token', { grant_type: 'password' })).body.error).toBe(
      'unsupported_grant_type',
    );
  });

  it('鍵は短い間だけ使え、切れる前に新しいものに替えられる', async () => {
    const first = await connect(alice, [notes]);
    await age('access_tokens', 'expires_at', '61 minutes');
    const expired = await knock(first.access_token);
    expect(expired.status).toBe(401);
    expect(expired.headers.get('WWW-Authenticate')).toContain('error="invalid_token"');

    expect((await refresh(first.refresh_token, 'https://other.example/a')).status).toBe(400);
    const second = (await refresh(first.refresh_token)).body;
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect(await statusOf(second.access_token)).toBe(200);
    // 受け取り損ねたアプリは、少しの間、前の鍵でやり直せる。
    expect((await refresh(first.refresh_token)).status).toBe(200);
    expect(await statusOf(second.access_token)).toBe(200);
    // ずっとあとに、前の鍵がまた使われたら、盗まれたとみなして切る。
    await age('refresh_tokens', 'replaced_at', '3 minutes');
    expect((await refresh(first.refresh_token)).body.error).toBe('invalid_grant');
    expect(await statusOf(second.access_token)).toBe(401);
    expect((await refresh(second.refresh_token)).body.error).toBe('invalid_grant');
  });

  it('長く使わなければ、つながりが切れて、掃除される', async () => {
    const { access_token, refresh_token } = await connect(alice, [notes]);
    await age('connections', 'seen_at', '91 days');
    expect(await statusOf(access_token)).toBe(401);
    expect((await refresh(refresh_token)).body.error).toBe('invalid_grant');
    // 受け取りに来なかったものも、一緒に片付ける。
    await allow(alice, [notes]);
    await age('connections', 'created_at', '2 days');
    expect((await purgeExpired(database.db)).connections).toBe(2);
    const { rows } = await database.pool.query('select * from connected_projects');
    expect(rows).toEqual([]);
  });

  it('データベースには、鍵をそのままでは残さない', async () => {
    const { access_token, refresh_token } = await connect(alice, [notes]);
    const { rows } = await database.pool.query(
      `select (select string_agg(a::text, ' ') from account.access_tokens a)
        || (select string_agg(r::text, ' ') from account.refresh_tokens r) as all`,
    );
    expect(rows[0].all).not.toContain(access_token);
    expect(rows[0].all).not.toContain(refresh_token);
  });
});

describe('つないだあと', () => {
  it('つないでいるアプリを見て、見せるプロジェクトを変えて、切る', async () => {
    const diary = await createBlankProject(alice, 'Diary');
    const { access_token, id } = await connect(alice, [notes]);
    expect(await listConnections(alice)).toMatchObject({
      address: MCP,
      connections: [{ id, app: { name: 'Claude' }, projectIds: [notes.id] }],
    });
    expect(await shown(access_token)).toEqual(['Notes']);

    const path = `/account/connections/${id}`;
    await ok(call(alice, 'PUT', `${path}/projects`, { projectIds: [diary.id] }));
    expect(await shown(access_token)).toEqual(['Diary']);

    await ok(call(alice, 'DELETE', path));
    expect(await statusOf(access_token)).toBe(401);
    expect((await listConnections(alice)).connections).toEqual([]);
  });

  it('ほかの人のつながりは、見えず、変えられず、切れない', async () => {
    await invite(bob);
    const { access_token, id } = await connect(alice, [notes]);
    expect((await listConnections(bob)).connections).toEqual([]);
    const path = `/account/connections/${id}`;
    const body = { projectIds: [notes.id] };
    await expectError(call(bob, 'PUT', `${path}/projects`, body), 404, 'not_found');
    await call(bob, 'DELETE', path);
    expect(await statusOf(access_token)).toBe(200);
  });

  it('アプリの側からも切れる', async () => {
    const first = await connect(alice, [notes]);
    expect((await post('revoke', { token: first.refresh_token, client_id: 'x' })).status).toBe(200);
    expect(await statusOf(first.access_token)).toBe(200);
    await post('revoke', { token: first.refresh_token, client_id: CLAUDE });
    expect(await statusOf(first.access_token)).toBe(401);
  });

  it('ログインの通行証では呼べず、鍵でほかのAPIは呼べない', async () => {
    const { access_token } = await connect(alice, [notes]);
    const response = await rawRequest(`${URLS.notes}/api/projects`, {
      headers: { Authorization: `Bearer ${access_token}` },
    });
    expect(response.status).toBe(401);
  });

  it('つないでいないサイトの画面からは呼べない', async () => {
    const { access_token } = await connect(alice, [notes]);
    const from = async (Origin: string) =>
      (await knock(access_token, { headers: { Origin } })).status;
    expect(await from('https://evil.example')).toBe(403);
    expect(await from('https://claude.ai')).toBe(200);
    expect(await from(URLS.notes)).toBe(200);
  });
});

describe('許可が自動で終わるとき', () => {
  it('参加者がつなげるかは所有者が決め、やめればすぐに読めなくなる', async () => {
    await invite(bob);
    await change(notes, { membersConnect: true });
    const { access_token } = await connect(bob, [notes]);
    expect(await shown(access_token)).toEqual(['Notes']);
    await expectError(
      call(bob, 'PATCH', `/projects/${notes.slug}`, { membersConnect: false }),
      403,
      'forbidden',
    );
    await change(notes, { membersConnect: false });
    expect(await shown(access_token)).toEqual([]);
  });

  it('プロジェクトから外れた人のアプリは読めない。また参加しても、許可し直すまでは読めない', async () => {
    await invite(bob);
    await change(notes, { membersConnect: true });
    const { access_token } = await connect(bob, [notes]);
    const { id } = await ok(call<Me>(bob, 'POST', '/session'));
    await ok(call(alice, 'DELETE', `/projects/${notes.slug}/members/${id}`));
    expect(await shown(access_token)).toEqual([]);
    await invite(bob);
    expect(await shown(access_token)).toEqual([]);
    expect((await listConnections(bob)).connections).toMatchObject([{ projectIds: [] }]);
  });

  it('AIをオフにしたプロジェクトと、削除したプロジェクトは読めない', async () => {
    const diary = await createBlankProject(alice, 'Diary');
    const { access_token, id } = await connect(alice, [notes, diary]);
    await change(notes, { ai: false });
    expect(await shown(access_token)).toEqual(['Diary']);
    // オフの間に、ほかのプロジェクトを選び直しても、選んだままにできる。
    await ok(
      call(alice, 'PUT', `/account/connections/${id}/projects`, {
        projectIds: [notes.id, diary.id],
      }),
    );
    await change(notes, { ai: true });
    expect(await shown(access_token)).toEqual(['Notes', 'Diary']);
    await ok(call(alice, 'DELETE', `/projects/${diary.slug}`));
    expect(await shown(access_token)).toEqual(['Notes']);
  });

  it('利用を止められた人と、退会した人のアプリは読めない', async () => {
    await invite(bob);
    await change(notes, { membersConnect: true });
    const { access_token } = await connect(bob, [notes]);
    const { id } = await ok(call<Me>(bob, 'POST', '/session'));
    await ok(manage('PUT', `/people/${id}/stop`, { reason: '試験' }));
    expect(await statusOf(access_token)).toBe(403);
    await ok(manage('DELETE', `/people/${id}/stop`));
    expect(await statusOf(access_token)).toBe(200);
    await ok(call(bob, 'DELETE', '/account'));
    expect(await statusOf(access_token)).toBe(401);
    const { rows } = await database.pool.query('select * from account.connections');
    expect(rows).toEqual([]);
  });
});

describe('プロジェクトの画面', () => {
  it('だれが、何につないでいるかを、参加者みんなが見られる', async () => {
    await invite(bob);
    const list = (who: Person) =>
      ok(call<ProjectConnection[]>(who, 'GET', `/projects/${notes.slug}/connections`));
    expect(await list(bob)).toEqual([]);
    const { id } = await connect(alice, [notes]);
    expect(await list(bob)).toMatchObject([
      { id, displayName: 'alice', appName: 'Claude', host: 'claude.ai' },
    ]);
    await change(notes, { ai: false });
    expect(await list(bob)).toEqual([]);
  });
});

describe('使いすぎ', () => {
  it('外部のAIの分は、本人の画面とは別に数える', async () => {
    const api = startApi({ request: { burst: 3, perSecond: 0.001 } });
    const { access_token } = await connect(alice, [notes]);
    const ask = async () =>
      api.request(MCP, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${access_token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
    for (let n = 0; n < 3; n++) expect((await ask()).status).toBe(200);
    const refused = await ask();
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect((await call(alice, 'GET', '/projects', undefined, api)).status).toBe(200);
  });
});

describe('公式のMCPクライアント', () => {
  it('アドレスを登録するだけで、許可をもらって、道具を使えるところまで進む', async () => {
    let asked: URL | null = null;
    const memory: Record<string, unknown> = {};
    const provider: OAuthClientProvider = {
      redirectUrl: 'http://127.0.0.1:3118/callback',
      clientMetadata: {
        client_name: 'パソコンのAI',
        redirect_uris: ['http://127.0.0.1:3118/callback'],
      },
      state: () => 'state-2',
      clientInformation: () => memory.client as never,
      saveClientInformation: (client) => {
        memory.client = client;
      },
      tokens: () => memory.tokens as never,
      saveTokens: (tokens) => {
        memory.tokens = tokens;
      },
      saveCodeVerifier: (verifier) => {
        memory.verifier = verifier;
      },
      codeVerifier: () => memory.verifier as string,
      redirectToAuthorization: (url) => {
        asked = url;
      },
    };
    const open = () =>
      new StreamableHTTPClientTransport(new URL(MCP), {
        authProvider: provider,
        fetch: async (url, init) => rawRequest(String(url), init),
      });
    const client = () =>
      new Client({ name: '試験', version: '1' }, { versionNegotiation: { mode: 'auto' } });

    const first = open();
    await expect(client().connect(first)).rejects.toThrow(UnauthorizedError);
    const url = asked as unknown as URL;
    expect(url.origin + url.pathname).toBe(`${URLS.account}/connect`);

    // 本人が、画面で許可する。
    const request = Object.fromEntries(url.searchParams);
    const { to } = await ok(
      call<ConnectionReply>(alice, 'POST', '/account/connections', {
        request,
        projectIds: [notes.id],
      }),
    );
    const reply = new URL(to).searchParams;
    expect(reply.get('state')).toBe('state-2');
    await first.finishAuth(reply);

    const connected = client();
    await connected.connect(open());
    const { tools } = await connected.listTools();
    expect(tools.map(({ name }) => name)).toEqual([
      'list_projects',
      'search',
      'fetch',
      'find_links',
      'list_notes',
    ]);
    const list = await ok(call<ConnectionList>(alice, 'GET', '/account/connections'));
    expect(list.connections).toMatchObject([{ app: { name: 'パソコンのAI', host: null } }]);
  });

  it.each(['auto', 'legacy'] as const)(
    '新しい決まりでも、前の決まりでも話せる（%s）',
    async (mode) => {
      const { access_token } = await connect(alice, [notes]);
      const client = await openClient(access_token, mode);
      expect(client.getNegotiatedProtocolVersion()).toBe(
        mode === 'auto' ? '2026-07-28' : '2025-11-25',
      );
      expect(client.getInstructions()).toContain('Brainoid Notes');
      const { tools } = await client.listTools();
      for (const { name, title, annotations, description } of tools) {
        expect(annotations, name).toMatchObject({ readOnlyHint: true, destructiveHint: false });
        expect(title && description, name).toBeTruthy();
      }
      const result = await client.callTool({ name: 'list_projects', arguments: {} });
      expect(result.structuredContent).toMatchObject({ projects: [{ name: 'Notes' }] });
      await client.close();
    },
  );

  it('知らせを待ち続けるつなぎ方は断る', async () => {
    const { access_token } = await connect(alice, [notes]);
    expect((await knock(access_token, { method: 'GET', body: null })).status).toBe(405);
    const large = JSON.stringify({ text: 'あ'.repeat(30_000) });
    expect((await knock(access_token, { body: large })).status).toBe(413);
  });
});
