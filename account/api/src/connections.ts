import {
  allowConnectionSchema,
  askConnectionSchema,
  type ConnectionList,
  type ConnectionPreview,
  type ConnectionReply,
  type ConnectionRequest,
  changeConnectionSchema,
  MCP_PATH,
} from '@brainoid/account-contract';
import type { AppEnv, Entrance } from '@brainoid/account-core';
import {
  allowApp,
  canReturnTo,
  describeApp,
  endConnection,
  type FindClient,
} from '@brainoid/account-core';
import {
  listConnectable,
  listOwnConnections,
  requireOwnConnection,
  requireRoomForConnection,
  showProjects,
} from '@brainoid/notes-core';
import type { Database } from '@brainoid/shared-server';
import { AppError, readId, readJson } from '@brainoid/shared-server';
import { Hono } from 'hono';

/** 本人が、外部のアプリに許可を出し、あとから見直して、切る。Accountの画面だけが呼ぶ。 */
export interface ConnectionDependencies
  extends Pick<Entrance, 'places' | 'limited' | 'members' | 'unlessPaused'> {
  db: Database;
  findClient: FindClient;
}

export function connectionRoutes({
  db,
  places,
  limited,
  findClient,
  members,
  unlessPaused,
}: ConnectionDependencies): Hono<AppEnv> {
  /** 運営する人が、外部のAIとの連携を止めていない間だけ通す。 */
  const open = unlessPaused('outside');
  const address = places.urlOf('notes', MCP_PATH).href;
  const issuer = places.urlOf('account').origin;

  /**
   * アプリからの頼みを読む。URLはだれでも作れるので、画面に見せるときも、許可するときも、ここで確かめる。
   * おかしな頼みは、アプリへ戻さずに、この画面で断る。戻すと、どこへでも飛ばせるリンクとして使われてしまう。
   */
  async function readRequest(request: ConnectionRequest) {
    const { client_id: clientId = '', redirect_uri: redirectUri = '', state } = request;
    const client = await findClient(clientId);
    if (!client) {
      throw new AppError(
        'bad_request',
        '連携しようとしているアプリを確認できませんでした。アプリの画面に戻って、もう一度連携してください',
      );
    }
    if (!canReturnTo(client, redirectUri)) {
      throw new AppError(
        'bad_request',
        'アプリが事前に登録したものとは異なるURLへ戻ろうとしています。安全のため、連携できません',
      );
    }
    const { code_challenge: challenge = '', resource = address } = request;
    const isSafe =
      request.response_type === 'code' &&
      request.code_challenge_method === 'S256' &&
      /^[\w-]{43}$/.test(challenge);
    if (!isSafe) {
      throw new AppError(
        'bad_request',
        'このアプリは、Brainoidとの連携に必要な安全な接続方式（OAuth 2.1のPKCE）に対応していません',
      );
    }
    if (resource !== address) {
      throw new AppError(
        'bad_request',
        `アプリに登録したURLが違います。「${address}」を登録してください`,
      );
    }
    const returnWith = (answer: Record<string, string>): ConnectionReply => {
      const to = new URL(redirectUri);
      const all = { ...answer, ...(state === undefined ? {} : { state }), iss: issuer };
      for (const [name, value] of Object.entries(all)) to.searchParams.set(name, value);
      return { to: to.href };
    };
    return {
      clientId,
      redirectUri,
      challenge,
      returnWith,
      app: describeApp(client.name, redirectUri),
    };
  }

  return new Hono<AppEnv>()
    .use(...members)
    .get('/', async (c) => {
      const [connections, projects] = await Promise.all([
        listOwnConnections(db, c.get('identity').uid),
        listConnectable(db, c.get('user').id),
      ]);
      return c.json({ connections, projects, address } satisfies ConnectionList);
    })
    .post('/preview', open, async (c) => {
      const { request } = await readJson(c, askConnectionSchema);
      const { app } = await readRequest(request);
      const projects = await listConnectable(db, c.get('user').id);
      return c.json({ app, projects } satisfies ConnectionPreview);
    })
    .post('/refusal', async (c) => {
      const { request } = await readJson(c, askConnectionSchema);
      const { returnWith } = await readRequest(request);
      return c.json(returnWith({ error: 'access_denied' }));
    })
    .post('/', open, limited.changing(5), async (c) => {
      const { request, projectIds } = await readJson(c, allowConnectionSchema);
      const { returnWith, app, clientId, redirectUri, challenge } = await readRequest(request);
      const { uid } = c.get('identity');
      await requireRoomForConnection(db, uid);
      const code = await db.transaction(async (tx) => {
        const { name, host } = app;
        const facts = { uid, product: 'notes', clientId, name, host } as const;
        const allowed = await allowApp(tx, { ...facts, redirectUri, challenge });
        await showProjects(tx, c.get('user').id, allowed.id, projectIds);
        return allowed.code;
      });
      return c.json(returnWith({ code }));
    })
    .put('/:connectionId/projects', limited.changing(1), async (c) => {
      const id = readId(c.req.param('connectionId'));
      const { projectIds } = await readJson(c, changeConnectionSchema);
      await requireOwnConnection(db, c.get('identity').uid, id);
      await showProjects(db, c.get('user').id, id, projectIds);
      return c.body(null, 204);
    })
    .delete('/:connectionId', async (c) => {
      await endConnection(db, c.get('identity').uid, readId(c.req.param('connectionId')));
      return c.body(null, 204);
    });
}
