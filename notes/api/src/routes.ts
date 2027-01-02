import { acceptInviteSchema, inviteTokenSchema } from '@brainoid/account-contract';
import type { AppEnv, Entrance, PlusEnv, SignupEnv } from '@brainoid/account-core';
import { issuePass } from '@brainoid/account-core';
import type { OpenedDrive } from '@brainoid/drive-core';
import { imageDrive } from '@brainoid/drive-core';
import {
  createProjectSchema,
  type PublicNote,
  type PublicNoteList,
  type SyncTicket,
  updateMemberSchema,
  updateProjectSchema,
} from '@brainoid/notes-contract';
import type { AskingEnv } from '@brainoid/notes-core';
import {
  acceptInvite,
  addGuide,
  canTidy,
  changeRole,
  createInvite,
  createProject,
  deleteProject,
  type Enqueue,
  findPublicImage,
  getProject,
  listInvites,
  listMembers,
  listProjectConnections,
  listProjects,
  listPublicNotes,
  previewInvite,
  readPublicNote,
  removeMember,
  restoreProject,
  revokeInvite,
  updateProject,
} from '@brainoid/notes-core';
import type { Allowed, Database } from '@brainoid/shared-server';
import { AppError, readId, readJson, readSkip } from '@brainoid/shared-server';
import { type Context, Hono } from 'hono';
import { noteRoutes } from './project-routes.ts';

export interface NotesDependencies extends Entrance {
  db: Database;
  env: AskingEnv & SignupEnv & PlusEnv;
  /** AIの仕事の渡し先。なければ、AIは使えない。 */
  enqueue: Enqueue | null;
  files: OpenedDrive | null;
}

/** プロジェクト、ノート、招待、一般公開、同期サーバーへの引換券。 */
export function notesRoutes({
  db,
  env,
  enqueue,
  files,
  places,
  limited,
  authenticated,
  members,
  unlessPaused,
}: NotesDependencies): Hono<AppEnv> {
  const { visiting } = limited;
  const tidies = canTidy(env, enqueue);
  const routes = new Hono<AppEnv>();
  routes.use('/public/*', unlessPaused('public'));
  for (const path of ['/projects', '/public', '/invites', '/sync']) {
    routes.use(`${path}/*`, places.only('notes'));
  }

  // 同期サーバーは別のアドレスにあり、cookieが届かない。代わりに、1回だけ使える引換券を渡す。
  routes.post('/sync/ticket', ...members, async (c) =>
    c.json({
      ticket: await issuePass(db, c.get('identity').loginId, 'sync'),
    } satisfies SyncTicket),
  );

  // 招待のトークンはURLに載せない。URLはアクセスログに残るため、本文で受け取る。
  routes.post('/invites/preview', visiting, async (c) => {
    const { token } = await readJson(c, inviteTokenSchema);
    return c.json(await previewInvite(db, token));
  });
  routes.post('/invites/accept', authenticated, async (c) => {
    const { token, agreedTerms } = await readJson(c, acceptInviteSchema);
    return c.json(await acceptInvite(db, env, c.get('identity'), token, agreedTerms));
  });

  // 一般公開したノートと、その一覧。ログインしていなくても読めるのは、これだけ。
  routes.get('/public/projects/:slug/notes', visiting, async (c) =>
    respondInPublic(c, await listPublicNotes(db, c.req.param('slug'), readSkip(c))),
  );
  routes.get('/public/projects/:slug/note-by-title', visiting, async (c) =>
    respondInPublic(c, await readPublicNote(db, c.req.param('slug'), c.req.query('title') ?? '')),
  );

  // 公開中のノートに貼った画像。見えるのは縮小版だけで、撮影した場所は入っていない。
  routes.get('/public/projects/:slug/images/:fileId', visiting, async (c) => {
    const drive = imageDrive(files);
    const file = await findPublicImage(db, c.req.param('slug'), readId(c.req.param('fileId')));
    return c.body(await drive.readSmall(file), 200, {
      'Content-Type': file.smallType ?? file.type,
      'Content-Length': String(file.smallSize ?? file.size),
      'Cache-Control': 'private, max-age=300',
      'X-Robots-Tag': 'noindex',
    });
  });

  const projects = new Hono<AppEnv>()
    .use(...members)
    .get('/', async (c) => c.json(await listProjects(db, c.get('user').id)))
    .post('/', limited.changing(10), limited.writing(db), async (c) => {
      const { name } = await readJson(c, createProjectSchema);
      const project = await createProject(db, c.get('user').id, name);
      await addGuide(db, project, c.get('user').id, enqueue !== null);
      return c.json(project, 201);
    })
    .get('/:slug', async (c) => c.json(await getProject(db, c.get('user').id, c.req.param('slug'))))
    .patch('/:slug', async (c) => {
      const changes = await readJson(c, updateProjectSchema);
      if (changes.tidies && !tidies) {
        throw new AppError('bad_request', '現在、ノートの自動整理は利用できません');
      }
      return c.json(await updateProject(db, c.get('user').id, c.req.param('slug'), changes));
    })
    .delete('/:slug', async (c) => {
      await deleteProject(db, c.get('user').id, c.req.param('slug'));
      return c.body(null, 204);
    })
    .post('/:slug/restore', async (c) =>
      c.json(await restoreProject(db, c.get('user').id, c.req.param('slug'))),
    )
    .get('/:slug/members', async (c) =>
      c.json(await listMembers(db, c.get('user').id, c.req.param('slug'))),
    )
    .patch('/:slug/members/:userId', async (c) => {
      const { role } = await readJson(c, updateMemberSchema);
      const target = readId(c.req.param('userId'));
      await changeRole(db, c.get('user').id, c.req.param('slug'), target, role);
      return c.body(null, 204);
    })
    .delete('/:slug/members/:userId', async (c) => {
      const target = readId(c.req.param('userId'));
      await removeMember(db, c.get('user').id, c.req.param('slug'), target);
      return c.body(null, 204);
    })
    .get('/:slug/connections', async (c) => {
      const project = await getProject(db, c.get('user').id, c.req.param('slug'));
      return c.json(await listProjectConnections(db, project));
    })
    .get('/:slug/invites', async (c) =>
      c.json(await listInvites(db, c.get('user').id, c.req.param('slug'))),
    )
    .post('/:slug/invites', limited.changing(10), async (c) =>
      c.json(await createInvite(db, c.get('user'), c.req.param('slug')), 201),
    )
    .delete('/:slug/invites/:inviteId', async (c) => {
      const inviteId = readId(c.req.param('inviteId'));
      await revokeInvite(db, c.get('user').id, c.req.param('slug'), inviteId);
      return c.body(null, 204);
    });
  projects.route(
    '/:slug',
    noteRoutes({ db, env, enqueue, drive: files?.drive ?? null }, limited, unlessPaused('files')),
  );
  routes.route('/projects', projects);

  return routes;
}

function respondInPublic(c: Context, shown: PublicNote | PublicNoteList): Response {
  const body = JSON.stringify(shown);
  return c.body(body, 200, {
    'Content-Type': 'application/json',
    // 長いノートを繰り返し読まれても、大きさに合わせて数えられるようにする。
    'Content-Length': String(Buffer.byteLength(body)),
    'X-Robots-Tag': 'noindex',
  });
}

/** filesは、画面がファイルの中身を直接やりとりする相手。 */
export function allowedAtNotes(env: { SYNC_URL: string }, files: string | null): Allowed {
  const storage = files ? [files] : [];
  return {
    connections: [new URL(env.SYNC_URL).origin, ...storage],
    // blob:は、選んだ録音の長さを、送る前に画面で読むため。
    media: ["'self'", 'blob:', ...storage],
  };
}
