import { createHash } from 'node:crypto';
import type {
  ConnectionList,
  ConnectionReply,
  ConnectionRequest,
} from '@brainoid/account/contract';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { call, descriptions, ok, type Person, rawRequest, URLS } from './setup.ts';

/** 外部のアプリ（ClaudeやChatGPTなど）の代わりに、つないで、許可をもらい、ノートを読む。 */

export const MCP = `${URLS.notes}/mcp`;
export const CLAUDE = 'https://claude.ai/oauth/test-client';
export const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
descriptions.set(CLAUDE, {
  client_id: CLAUDE,
  client_name: 'Claude',
  redirect_uris: [CLAUDE_CALLBACK],
});

const VERIFIER = 'v'.repeat(43);
const challengeOf = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

/** アプリが、許可の画面のURLに付けてくる頼み。 */
export const requestOf = (changes: Partial<ConnectionRequest> = {}): ConnectionRequest => ({
  response_type: 'code',
  client_id: CLAUDE,
  redirect_uri: CLAUDE_CALLBACK,
  state: 'state-1',
  code_challenge: challengeOf(VERIFIER),
  code_challenge_method: 'S256',
  resource: MCP,
  ...changes,
});

export interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  scope: string;
  token_type: string;
}

/** アプリのサーバーが、Accountを呼ぶ。 */
export async function post(path: string, form: Record<string, string>) {
  const response = await rawRequest(`${URLS.account}/api/oauth/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: (text ? JSON.parse(text) : null) as Tokens & { error?: string },
  };
}

/** 本人が許可して、アプリが受け取る引換券。 */
export async function allow(
  who: Person,
  projects: readonly { id: string }[],
  request = requestOf(),
): Promise<string> {
  const projectIds = projects.map(({ id }) => id);
  const { to } = await ok(
    call<ConnectionReply>(who, 'POST', '/account/connections', { request, projectIds }),
  );
  return new URL(to).searchParams.get('code') ?? '';
}

export const exchange = (code: string, changes: Record<string, string> = {}) =>
  post('token', {
    grant_type: 'authorization_code',
    code,
    client_id: CLAUDE,
    redirect_uri: CLAUDE_CALLBACK,
    code_verifier: VERIFIER,
    resource: MCP,
    ...changes,
  });

export const refresh = (token: string, clientId = CLAUDE) =>
  post('token', { grant_type: 'refresh_token', refresh_token: token, client_id: clientId });

/** つないで、鍵をもらうところまで。 */
export async function connect(
  who: Person,
  projects: readonly { id: string }[],
): Promise<Tokens & { id: string }> {
  const { body } = await exchange(await allow(who, projects));
  const { connections } = await listConnections(who);
  return { ...body, id: connections[0]?.id ?? '' };
}

export const listConnections = (who: Person) =>
  ok(call<ConnectionList>(who, 'GET', '/account/connections'));

/** 鍵を付けて、MCPの入口を1回呼ぶ。 */
export const knock = (token: string | null, init: RequestInit = {}, url = MCP) =>
  rawRequest(url, {
    method: 'POST',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  });

export type Era = 'legacy' | 'auto';
/** 公式のMCPクライアントでつなぐ。 */
export async function openClient(token: string, mode: Era = 'auto'): Promise<Client> {
  const client = new Client({ name: '試験', version: '1' }, { versionNegotiation: { mode } });
  const transport = new StreamableHTTPClientTransport(new URL(MCP), {
    authProvider: { token: async () => token },
    fetch: async (url, init) => rawRequest(String(url), init),
  });
  await client.connect(transport);
  return client;
}

/** 道具を1つ使う。断られたら、その言葉を投げる。 */
// biome-ignore lint/suspicious/noExplicitAny: 道具ごとに、答えの形が違う。
export async function use<T = any>(
  token: string,
  name: string,
  input: Record<string, unknown> = {},
): Promise<T> {
  const client = await openClient(token);
  const result = await client.callTool({ name, arguments: input });
  await client.close();
  const [first] = result.content as { type: string; text: string }[];
  if (result.isError) throw new Error(first?.text);
  return result.structuredContent as T;
}
