import { endConnectionOf, registerClient, renewTokens, useConnectionCode } from '@brainoid/account';
import { CLIENT_ID_MAX, READ_NOTES } from '@brainoid/account/contract';
import { type Context, Hono } from 'hono';
import type { Database } from '../db/client.ts';
import type { AppEnv } from './app.ts';
import type { HttpLimits } from './limiting.ts';
import type { Places } from './places.ts';

/**
 * 外部のアプリ（ClaudeやChatGPTなど）に、本人の許可を渡す入口。決まりはOAuth 2.1と、MCPの「Authorization」に合わせる。
 *
 *   アプリ → Notes /mcp（断られて、許可をもらう場所を知る）→ Account /connect（本人が許可する画面）
 *     → アプリへ戻る → Account /api/oauth/token（引換券を、鍵に替える）→ Notes /mcp
 *
 * ここを呼ぶのは、アプリのサーバーで、画面ではない。cookieは見ない。失敗の形も、OAuthの決まりに合わせる。
 * 本人が許可するところは、http/connections.ts にある。
 */

export const CONNECT_PATH = '/connect';
export const MCP_PATH = '/mcp';
const METADATA = '/.well-known/oauth-protected-resource';
export const MCP_METADATA_PATH = `${METADATA}${MCP_PATH}`;

interface OAuthDependencies {
  db: Database;
  places: Places;
  limited: HttpLimits;
}

/** アプリが最初に読む、つなぎ方の説明。決まった場所に置く。 */
export function oauthMetadata({ places, limited }: Omit<OAuthDependencies, 'db'>): Hono<AppEnv> {
  const account = places.urlOf('account').origin;
  const resource = {
    resource: places.urlOf('notes', MCP_PATH).href,
    authorization_servers: [account],
    scopes_supported: [READ_NOTES],
    bearer_methods_supported: ['header'],
    resource_name: 'Brainoid Notes',
  };
  const server = {
    issuer: account,
    authorization_endpoint: account + CONNECT_PATH,
    token_endpoint: `${account}/api/oauth/token`,
    registration_endpoint: `${account}/api/oauth/register`,
    revocation_endpoint: `${account}/api/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [READ_NOTES, 'offline_access'],
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true,
  };
  const { visiting } = limited;
  const atNotes = places.only('notes');
  const atAccount = places.only('account');
  return (
    new Hono<AppEnv>()
      .get(METADATA, atNotes, visiting, (c) => c.json(resource))
      .get(MCP_METADATA_PATH, atNotes, visiting, (c) => c.json(resource))
      .get('/.well-known/oauth-authorization-server', atAccount, visiting, (c) => c.json(server))
      // 画面を返すと、ほかの場所も探しているアプリが、読めない答えを受け取ってしまう。
      .all('/.well-known/*', visiting, (c) => c.json({ error: 'not_found' }, 404))
  );
}

type Problem =
  'invalid_request' | 'invalid_grant' | 'unsupported_grant_type' | 'invalid_redirect_uri';
const refuse = (c: Context, error: Problem, description: string) =>
  c.json({ error, error_description: description }, 400);

export function oauthRoutes({ db, places, limited }: OAuthDependencies): Hono<AppEnv> {
  /** 送られた文字。長すぎるものは、ないものとして扱う。 */
  const readForm = async (c: Context) => {
    const form = new URLSearchParams(await c.req.text());
    return (name: string) => {
      const value = form.get(name) ?? '';
      return value.length <= CLIENT_ID_MAX ? value : '';
    };
  };

  return new Hono<AppEnv>()
    .use(places.only('account'), limited.visiting)
    .post('/token', async (c) => {
      const read = await readForm(c);
      const resource = read('resource');
      if (resource && resource !== places.urlOf('notes', MCP_PATH).href) {
        return refuse(c, 'invalid_request', 'The resource is not available here');
      }
      const clientId = read('client_id');
      const kind = read('grant_type');
      if (kind !== 'authorization_code' && kind !== 'refresh_token') {
        return refuse(c, 'unsupported_grant_type', 'Use authorization_code or refresh_token');
      }
      const tokens =
        kind === 'authorization_code'
          ? await useConnectionCode(db, {
              code: read('code'),
              clientId,
              redirectUri: read('redirect_uri'),
              verifier: read('code_verifier'),
            })
          : await renewTokens(db, { refreshToken: read('refresh_token'), clientId });
      if (!tokens) {
        return refuse(c, 'invalid_grant', 'The grant is invalid, expired, used, or disconnected');
      }
      return c.json({
        access_token: tokens.accessToken,
        token_type: 'Bearer',
        expires_in: tokens.expiresIn,
        refresh_token: tokens.refreshToken,
        scope: READ_NOTES,
      });
    })
    .post('/register', async (c) => {
      const client = registerClient(await c.req.json().catch(() => null));
      if (!client) {
        return refuse(
          c,
          'invalid_redirect_uri',
          'redirect_uris needs an https URL or a loopback http URL',
        );
      }
      return c.json(
        {
          client_id: client.id,
          ...(client.name ? { client_name: client.name } : {}),
          redirect_uris: client.redirectUris,
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        },
        201,
      );
    })
    .post('/revoke', async (c) => {
      const read = await readForm(c);
      await endConnectionOf(db, read('token'), read('client_id'));
      // 知らない文字でも、使えないことに変わりはないので、成功と答える決まり。
      return c.body(null, 200);
    });
}
