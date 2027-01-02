import { MCP_METADATA_PATH, MCP_PATH, READ_NOTES } from '@brainoid/account-contract';
import type { AppEnv, Entrance } from '@brainoid/account-core';
import { findConnection, findUser, type OpenConnection } from '@brainoid/account-core';
import { listShown } from '@brainoid/notes-core';
import type { Database } from '@brainoid/shared-server';
import { AppError, log } from '@brainoid/shared-server';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { type Context, Hono } from 'hono';
import { createNotesServer, type Reader } from './mcp-server.ts';

/**
 * 外部のAI（ClaudeやChatGPTなど）が、ノートを読みに来る入口（MCP）。
 *
 * だれの、どのつながりかは、付いてきた鍵だけで決める。cookieは見ないので、ほかのサイトの画面から、
 * ログインしている人のふりをして呼ばれることはない。呼ばれるたびに、つながりが切れていないかと、
 * 本人の利用が止められていないかと、どのプロジェクトを読んでよいかを確かめる。
 */
const MAX_BODY_BYTES = 64 * 1024;

interface McpDependencies extends Pick<Entrance, 'places' | 'limited' | 'unlessPaused'> {
  db: Database;
  env: { APP_VERSION: string };
}

export function mcpRoutes({
  db,
  env,
  places,
  limited,
  unlessPaused,
}: McpDependencies): Hono<AppEnv> {
  const open = unlessPaused('outside');
  const metadata = places.urlOf('notes', MCP_METADATA_PATH).href;
  const { origin } = places.urlOf('notes');

  /** 鍵がないか、もう使えない。アプリは、ここに書かれた場所を読んで、本人に許可をもらい直す。 */
  function askForPermission(c: Context<AppEnv>, hasToken: boolean): Response {
    limited.countStranger(c);
    const facts = [
      ...(hasToken ? ['error="invalid_token"'] : []),
      `resource_metadata="${metadata}"`,
      `scope="${READ_NOTES}"`,
    ];
    c.header('WWW-Authenticate', `Bearer ${facts.join(', ')}`);
    return c.json({ error: hasToken ? 'invalid_token' : 'unauthorized' }, 401);
  }

  /** ブラウザの画面から呼ばれたなら、つないだアプリのものだけを通す。 */
  function requireKnownOrigin(c: Context, { host }: OpenConnection): void {
    const from = c.req.header('Origin');
    if (!from || from === origin || (host && from === `https://${host}`)) return;
    throw new AppError('forbidden', 'この画面からは連携できません');
  }

  async function answer(request: Request, reader: Reader): Promise<Response> {
    const handler = createMcpHandler(() => createNotesServer(reader), {
      maxRequestBodySize: MAX_BODY_BYTES,
      // 変わったことを知らせ続けるつなぎ方には応えない。つないだままの相手が、順番をふさいでしまう。
      maxSubscriptions: 0,
      onerror: (err) => log.warn({ err }, '外部のAIからのリクエストを処理できませんでした'),
    });
    const response = await handler.fetch(request);
    // 中身ができあがるまで待つ。先に返すと、まだ調べている途中なのに、次の番が始まってしまう。
    const body = await response.arrayBuffer();
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'no-store');
    return new Response(body.byteLength ? body : null, { status: response.status, headers });
  }

  return new Hono<AppEnv>().all(MCP_PATH, places.only('notes'), open, async (c) => {
    c.header('Cache-Control', 'no-store');
    const [, token] = c.req.header('Authorization')?.match(/^Bearer +([\w.~+/=-]+)$/i) ?? [];
    const connection = token ? await findConnection(db, 'notes', token) : null;
    const user = connection && (await findUser(db, connection));
    if (!connection || !user) return askForPermission(c, token !== undefined);
    requireKnownOrigin(c, connection);
    return limited.inOutsideTurn(connection.uid, async () =>
      answer(c.req.raw, {
        db,
        userId: user.id,
        projects: await listShown(db, user.id, connection.id),
        urlOf: ({ slug }, title) =>
          new URL(`/projects/${slug}/notes/${encodeURIComponent(title)}`, origin).href,
        origin,
        version: env.APP_VERSION,
      }),
    );
  });
}
