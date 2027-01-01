import {
  acceptInviteSchema,
  addPresetClassSchema,
  agreeSchema,
  answerQuestionSchema,
  applyCouponSchema,
  approveAgentSchema,
  askSchema,
  chatQuestionSchema,
  checkAgentSchema,
  couponTokenSchema,
  createCouponSchema,
  createNoteSchema,
  createProjectSchema,
  decideSuggestionSchema,
  type ErrorBody,
  existingTitlesSchema,
  findPeopleSchema,
  importSchema,
  inviteTokenSchema,
  isDay,
  nameSpeakerSchema,
  openPaymentSchema,
  type ProjectSummary,
  type PublicConfig,
  type PublicNote,
  type PublicNoteList,
  requestRewriteSchema,
  savePageSchema,
  startRecordingSchema,
  stopPersonSchema,
  stopPublicationSchema,
  tickTaskSchema,
  updateAccountSchema,
  updateMemberSchema,
  updateNoteSchema,
  updateProfileSchema,
  updateProjectSchema,
} from '@brainoid/contract';
import { LOCAL_FILES, type OpenedDrive, openDrive } from '@brainoid/drive';
import { sql } from 'drizzle-orm';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { secureHeaders } from 'hono/secure-headers';
import { z } from 'zod';
import { approveAgent, getAgent, listAgents, runAgentNow, stopAgent } from '../ai/agents.ts';
import { askForReply } from '../ai/asking.ts';
import { askInChat, deleteChat, getChat, listChats, stopAnswering } from '../ai/chatting.ts';
import { findCheck, requestCheck } from '../ai/checking.ts';
import { createQueue, type Enqueue } from '../ai/queue.ts';
import { dropRewrite, getRewrite, requestRewrite } from '../ai/rewriting.ts';
import { getAccountPlan, listReplies, stopReply } from '../ai/runs.ts';
import { decideSuggestion, listSuggestions } from '../ai/suggestions.ts';
import { findPeople, restorePerson, stopPerson } from '../auth/people.ts';
import { termsOf } from '../auth/terms.ts';
import { changeUsername } from '../auth/usernames.ts';
import { findUser, isAdmin, openSession, toMe, type User, updateProfile } from '../auth/users.ts';
import type { Identity, VerifyToken } from '../auth/verify.ts';
import { previewWithdrawal, withdraw } from '../auth/withdrawal.ts';
import type { Database } from '../db/client.ts';
import type { ServerEnv } from '../env.ts';
import { LIMITS, type Limits, scaleLimits } from '../limits/limits.ts';
import { log } from '../log.ts';
import { findClass, suggestProperties } from '../notes/classes.ts';
import { getOrigin, getVersion, listVersions, restoreVersion } from '../notes/history.ts';
import { indexOwnEdits } from '../notes/indexing.ts';
import { changeKind } from '../notes/kinds.ts';
import {
  createNote,
  deleteNote,
  existingTitles,
  findNoteByTitle,
  getNote,
  listDeletedNotes,
  listNotes,
  readCursor,
  renameNote,
  restoreNote,
  suggestTitles,
} from '../notes/notes.ts';
import { findPage, savePage } from '../notes/pages.ts';
import { addPresetClass, listPresetClasses } from '../notes/preset-classes.ts';
import { keepNote, listProvisional, undoRun } from '../notes/provisional.ts';
import { listPublicNotes, readPublicNote } from '../notes/public.ts';
import { listPublished, publishNote, unpublishNote } from '../notes/publishing.ts';
import { collectNotes, findRelated } from '../notes/related.ts';
import { searchNotes } from '../notes/search.ts';
import {
  findPublication,
  getStop,
  liftStop,
  listStops,
  stopPublication,
} from '../notes/stopping.ts';
import { listTasks, tickTask } from '../notes/tasks.ts';
import { exportNote, exportProject, importNotes } from '../notes/transfer.ts';
import {
  applyCoupon,
  createCoupon,
  listCoupons,
  previewCoupon,
  revokeCoupon,
} from '../plans/coupons.ts';
import {
  catchUp,
  openPayment,
  receiveEvent,
  refreshPayment,
  startPayment,
} from '../plans/payments.ts';
import { connectCard } from '../plans/stripe.ts';
import { addGuide } from '../projects/guide.ts';
import {
  acceptInvite,
  createInvite,
  listInvites,
  previewInvite,
  revokeInvite,
} from '../projects/invites.ts';
import { changeRole, listMembers, removeMember } from '../projects/members.ts';
import {
  createProject,
  deleteProject,
  getProject,
  listProjects,
  restoreProject,
  updateProject,
} from '../projects/projects.ts';
import { answerQuestion, nameSpeaker } from '../recordings/answers.ts';
import {
  eraseRecording,
  getAudio,
  getTranscript,
  listRecordings,
  type RecordingDependencies,
  recordingAllowance,
  requestMinutes,
  startRecording,
  stopMinutes,
} from '../recordings/recordings.ts';
import { AppError } from './errors.ts';
import { HttpLimits } from './limiting.ts';
import { serveWeb } from './web.ts';

export interface AppDependencies {
  db: Database;
  verify: VerifyToken;
  env: ServerEnv;
  /** AIの仕事の渡し先。省くと、設定から決める。 */
  enqueue?: Enqueue | null;
  /** ファイルの置き場。省くと、設定から決める。 */
  files?: OpenedDrive | null;
  /** 相手ごとの上限。試験で差し替える。 */
  limits?: Limits;
}

export type AppEnv = {
  Bindings: { incoming?: { socket: { remoteAddress?: string } } };
  Variables: { identity: Identity; user: User };
};
type Env = AppEnv;

const MAX_BODY_BYTES = 64 * 1024;
// 画面は、130万文字までに分けて送ってくる。Cloud Runが受け取れるのは32MBまで。
const MAX_IMPORT_BYTES = 8 * 1024 * 1024;

export function createApp({
  db,
  verify,
  env,
  enqueue = createQueue(env),
  files = openDrive({ bucket: env.RECORDINGS_BUCKET, folder: env.FILES_DIR }),
  limits = scaleLimits(LIMITS, env.LIMITS_SCALE),
}: AppDependencies): Hono<Env> {
  const app = new Hono<Env>();
  const limited = new HttpLimits(db, limits, env.CLIENT_IP_HEADER);
  const { visiting } = limited;
  const card = connectCard(env);

  app.use(secureHeaders(securityHeaders(env, files?.origin ?? null)));
  app.onError((error, c) => respondWithError(c, error));

  const api = new Hono<Env>();

  api.use(async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });
  const small = limitBody(MAX_BODY_BYTES);
  // 手元の置き場。URLの中の印で守り、大きさも、そこで確かめる。本番では、Cloud Storageが受け取る。
  if (files?.routes) api.route(LOCAL_FILES, files.routes);
  // 取り込みの大きさは、だれが送ってきたかがわかってから、その道の中で確かめる。
  api.use((c, next) => (c.req.path.endsWith('/import') ? next() : small(c, next)));

  /** 本人確認だけを済ませる。招待を受ける前の人も通る。 */
  const authenticated = createMiddleware<Env>(async (c, next) => {
    try {
      const token = readBearer(c.req.header('Authorization'));
      if (!token) throw new AppError('unauthenticated', 'ログインしてください');
      c.set('identity', await verify(token));
    } catch (error) {
      limited.countStranger(c);
      throw error;
    }
    await limited.inTurn(c, next);
  });

  /** Brainoid Notesの利用者であることを確かめる。 */
  const registered = createMiddleware<Env>(async (c, next) => {
    const user = await findUser(db, c.get('identity'));
    if (!user) throw new AppError('invite_required', 'いまは招待された人だけが使えます');
    c.set('user', user);
    await next();
  });

  /** このサービスを運営する人であることを確かめる。 */
  const administrating = createMiddleware<Env>(async (c, next) => {
    if (!isAdmin(c.get('identity'), env)) {
      throw new AppError('forbidden', 'この操作は、このサービスを運営する人だけができます');
    }
    await next();
  });

  api.get('/health', visiting, (c) => c.json({ ok: true, version: env.APP_VERSION }));
  api.get('/ready', visiting, async (c) => {
    await db.execute(sql`select 1`);
    return c.json({ ok: true, version: env.APP_VERSION });
  });
  api.get('/config', visiting, (c) => {
    const { current, next } = termsOf(env);
    return c.json({
      auth: {
        apiKey: env.AUTH_API_KEY,
        authDomain: env.AUTH_DOMAIN,
        projectId: env.AUTH_PROJECT_ID,
        providers: env.SIGN_IN_PROVIDERS,
        emulatorUrl: env.AUTH_EMULATOR_URL ?? null,
      },
      syncUrl: env.SYNC_URL,
      ai: enqueue !== null,
      recordings: files !== null,
      inviteOnly: env.SIGNUP_MODE === 'invite',
      contactEmail: env.CONTACT_EMAIL ?? null,
      terms: current,
      nextTerms: next,
      // AIがなければ、AIプランを売っても、何も使えない。
      cardPlan: (enqueue && card?.plan) ?? null,
      version: env.APP_VERSION,
    } satisfies PublicConfig);
  });

  // 招待のトークンはURLに載せない。URLはアクセスログに残るため、本文で受け取る。
  api.post('/invites/preview', visiting, async (c) => {
    const { token } = await readJson(c, inviteTokenSchema);
    return c.json(await previewInvite(db, token));
  });
  api.post('/invites/accept', authenticated, async (c) => {
    const { token, agreedTerms } = await readJson(c, acceptInviteSchema);
    return c.json(await acceptInvite(db, env, c.get('identity'), token, agreedTerms));
  });

  // クーポンのトークンも、招待と同じ理由で、本文で受け取る。
  api.post('/coupons/preview', visiting, async (c) => {
    const { token } = await readJson(c, couponTokenSchema);
    return c.json(await previewCoupon(db, token));
  });
  api.post('/coupons/apply', authenticated, async (c) => {
    const { token, agreedTerms } = await readJson(c, applyCouponSchema);
    return c.json(await applyCoupon(db, env, c.get('identity'), token, agreedTerms));
  });

  // 運営する人だけの道。だれが呼んだかは、ここで1度だけ確かめる。この下に足した道も、必ず守られる。
  const admin = new Hono<Env>()
    .use(authenticated, registered, administrating)
    .get('/coupons', async (c) => c.json(await listCoupons(db)))
    .post('/coupons', async (c) => {
      const input = await readJson(c, createCouponSchema);
      return c.json(await createCoupon(db, c.get('user').id, input), 201);
    })
    .delete('/coupons/:couponId', async (c) => {
      await revokeCoupon(db, readId(c.req.param('couponId')));
      return c.body(null, 204);
    })
    .get('/publications/stops', async (c) => c.json(await listStops(db)))
    .delete('/publications/stops/:stopId', async (c) => {
      await liftStop(db, readId(c.req.param('stopId')));
      return c.body(null, 204);
    })
    .get('/publications', async (c) =>
      c.json(await findPublication(db, c.req.query('slug') ?? '', c.req.query('title') ?? '')),
    )
    .post('/publications/:noteId/stop', async (c) => {
      const { reason } = await readJson(c, stopPublicationSchema);
      const noteId = readId(c.req.param('noteId'));
      return c.json(await stopPublication(db, c.get('user').id, noteId, reason));
    })
    // 探す言葉はメールアドレスなので、アクセスログに残るURLには載せず、本文で受け取る。
    .post('/people/find', async (c) => {
      const { view, query } = await readJson(c, findPeopleSchema);
      return c.json(await findPeople(db, env, view, query));
    })
    .put('/people/:userId/stop', async (c) => {
      const { reason } = await readJson(c, stopPersonSchema);
      const target = readId(c.req.param('userId'));
      await stopPerson(db, env, card, c.get('user').id, target, reason);
      return c.body(null, 204);
    })
    .delete('/people/:userId/stop', async (c) => {
      await restorePerson(db, c.get('user').id, readId(c.req.param('userId')));
      return c.body(null, 204);
    });
  api.route('/admin', admin);

  // 一般公開したノートと、その一覧。ログインしていなくても読めるのは、これだけ。
  api.get('/public/projects/:slug/notes', visiting, async (c) =>
    respondInPublic(c, await listPublicNotes(db, c.req.param('slug'), readSkip(c))),
  );
  api.get('/public/projects/:slug/note-by-title', visiting, async (c) =>
    respondInPublic(c, await readPublicNote(db, c.req.param('slug'), c.req.query('title') ?? '')),
  );

  api.post('/session', authenticated, async (c) => {
    const join = () => limited.countSignup(c);
    const user = await openSession(db, c.get('identity'), env, undefined, join);
    return c.json(await toMe(db, user, env));
  });
  // 規約に同意して、使い始めるか、使い続ける。
  api.post('/session/agree', authenticated, async (c) => {
    const { version } = await readJson(c, agreeSchema);
    const join = () => limited.countSignup(c);
    const user = await openSession(db, c.get('identity'), env, version, join);
    return c.json(await toMe(db, user, env));
  });
  api.get('/account/plan', authenticated, registered, async (c) => {
    if (card) await catchUp(db, card, c.get('user').id);
    return c.json(await getAccountPlan(db, env, c.get('user').id));
  });

  const needCard = () => {
    if (card) return card;
    throw new AppError('payment_unavailable', 'いまは、カードでの支払いを受け付けていません');
  };
  const payment = new Hono<Env>()
    .use(authenticated, registered, limited.changing(5))
    .post('/start', async (c) => c.json(await startPayment(db, needCard(), c.get('user'))))
    .post('/open', async (c) => {
      const { to } = await readJson(c, openPaymentSchema);
      return c.json(await openPayment(db, needCard(), c.get('user').id, to));
    })
    // Stripeの画面から戻ったとき。知らせより先に着いても、いまの様子を見せる。
    .post('/refresh', async (c) => {
      await refreshPayment(db, needCard(), c.get('user').id);
      return c.json(await getAccountPlan(db, env, c.get('user').id));
    });
  api.route('/account/payment', payment);
  // Stripeが呼ぶ。署名を確かめられない相手は、ログインしていない相手として数える。
  api.post('/stripe/events', async (c) => {
    const body = await c.req.text();
    try {
      await receiveEvent(db, needCard(), body, c.req.header('Stripe-Signature') ?? '');
    } catch (error) {
      if (error instanceof AppError && error.code === 'bad_request') limited.countStranger(c);
      throw error;
    }
    return c.body(null, 204);
  });

  // 前の名前は、ほかの人が使えないように残り続ける。
  api.patch('/account', authenticated, registered, limited.changing(10), async (c) => {
    const { username } = await readJson(c, updateAccountSchema);
    await changeUsername(db, c.get('user').id, username, {
      isAdmin: isAdmin(c.get('identity'), env),
    });
    return c.json(await toMe(db, c.get('user'), env));
  });
  api.put('/account/profile', authenticated, registered, limited.changing(10), async (c) => {
    const profile = await readJson(c, updateProfileSchema);
    const user = await updateProfile(db, c.get('identity'), c.get('user').id, profile);
    return c.json(await toMe(db, user, env));
  });
  api.get('/account/withdrawal', authenticated, registered, async (c) =>
    c.json(await previewWithdrawal(db, c.get('user').id)),
  );
  api.delete('/account', authenticated, registered, async (c) => {
    await withdraw(db, card, c.get('identity'), c.get('user').id);
    return c.body(null, 204);
  });

  const projects = new Hono<Env>()
    .use(authenticated, registered)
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
  projects.route('/:slug', noteRoutes({ db, env, enqueue, drive: files?.drive ?? null }, limited));
  api.route('/projects', projects);

  api.all('*', visiting, () => {
    throw new AppError('not_found', 'このAPIはありません');
  });

  app.route('/api', api);
  if (env.WEB_DIST) {
    app.use(visiting);
    serveWeb(app, env.WEB_DIST);
  }
  return app;
}

const limitBody = (maxSize: number) =>
  bodyLimit({
    maxSize,
    onError: () => {
      throw new AppError('too_large', '送られた内容が大きすぎます');
    },
  });

const readBearer = (header: string | undefined) => header?.match(/^Bearer (\S+)$/)?.[1];

type NoteEnv = { Variables: Env['Variables'] & { project: ProjectSummary } };

/** ノートの操作。ログインの確認は、つなぎ先のprojectsが済ませている。 */
function noteRoutes(asking: RecordingDependencies, limited: HttpLimits): Hono<NoteEnv> {
  const { db } = asking;
  const writing = limited.writing(db);
  // 頼むたびに記録が残り、費用を数える間は、ほかの人が頼むのも待たせる。
  const asksAi = limited.changing(5);
  // 改名すると、このノートへのリンクを、ほかのノートの中でも書き換える。
  const renames = limited.changing(5);
  const large = limitBody(MAX_IMPORT_BYTES);
  // 読むのに時間がかかるものに付ける。その間に外された人には、読めたものを渡さない。
  const rechecking = createMiddleware<NoteEnv>(async (c, next) => {
    await next();
    if (!c.error) await getProject(db, c.get('user').id, c.get('project').slug);
  });
  // 自分の書いたものが、必ず入っているようにする。働かせすぎの人の分は、同期サーバーの反映を待ってもらう。
  const fresh = createMiddleware<NoteEnv>(async (c, next) => {
    if (!limited.isTired(c.get('identity').uid)) {
      await indexOwnEdits(db, c.get('project').id, c.get('user').id);
    }
    await rechecking(c, next);
  });
  const routes = new Hono<NoteEnv>();
  routes.use(async (c, next) => {
    c.set('project', await getProject(db, c.get('user').id, c.req.param('slug') ?? ''));
    await next();
  });

  return routes
    .get('/notes', async (c) => {
      const cursor = readCursor(c.req.query('after'));
      return c.json(await listNotes(db, c.get('project'), cursor));
    })
    .post('/notes', limited.changing(1), writing, async (c) => {
      const { title, kind } = await readJson(c, createNoteSchema);
      return c.json(await createNote(db, c.get('project'), c.get('user').id, title, kind), 201);
    })
    .get('/note-by-title', async (c) =>
      c.json(await findNoteByTitle(db, c.get('project'), c.req.query('title') ?? '')),
    )
    .get('/class', fresh, async (c) => {
      const project = c.get('project');
      return c.json(await findClass(db, project, c.req.query('title') ?? ''));
    })
    .get('/preset-classes', fresh, async (c) =>
      c.json(await listPresetClasses(db, c.get('project'))),
    )
    .post('/preset-classes', limited.changing(1), writing, async (c) => {
      const { title } = await readJson(c, addPresetClassSchema);
      return c.json(await addPresetClass(db, c.get('project'), c.get('user').id, title));
    })
    .get('/properties', async (c) =>
      c.json(await suggestProperties(db, c.get('project'), (c.req.query('q') ?? '').slice(0, 200))),
    )
    .get('/titles', async (c) =>
      c.json(
        await suggestTitles(
          db,
          c.get('project'),
          c.req.query('q') ?? '',
          c.req.query('relation') ?? '',
          c.req.query('fitting') !== undefined,
        ),
      ),
    )
    .get('/related', fresh, async (c) => {
      const project = c.get('project');
      const isAll = c.req.query('all') === '1';
      return c.json(await findRelated(db, project, c.req.query('title') ?? '', isAll));
    })
    .get('/collection', fresh, async (c) => {
      const project = c.get('project');
      const by = c.req.query('by') ?? '';
      return c.json(await collectNotes(db, project, c.req.query('title') ?? '', by));
    })
    .get('/tasks', fresh, async (c) => {
      const from = c.req.query('from');
      return c.json(
        await listTasks(db, c.get('project'), c.get('user').id, {
          on: readDay(c, 'on'),
          until: readDay(c, 'until'),
          from: from === undefined ? from : readId(from),
          isAll: c.req.query('all') === '1',
        }),
      );
    })
    .post('/tasks/tick', limited.changing(1), writing, async (c) => {
      const ticked = await readJson(c, tickTaskSchema);
      await tickTask(db, c.get('project'), c.get('user').id, ticked);
      return c.body(null, 204);
    })
    .get('/pages', fresh, async (c) =>
      c.json(await findPage(db, c.get('project'), c.req.query('url') ?? '')),
    )
    .post('/pages', limited.changing(2), writing, fresh, async (c) => {
      const page = await readJson(c, savePageSchema);
      return c.json(await savePage(db, c.get('project'), c.get('user').id, page));
    })
    .get('/search', fresh, async (c) => {
      const project = c.get('project');
      return c.json(await searchNotes(db, project, c.req.query('q') ?? '', readSkip(c)));
    })
    .post('/titles/existing', async (c) => {
      const { titles, from } = await readJson(c, existingTitlesSchema);
      return c.json(await existingTitles(db, c.get('project'), titles, from));
    })
    .get('/deleted-notes', async (c) => c.json(await listDeletedNotes(db, c.get('project'))))
    .post('/import', limited.reading, writing, limited.importing, large, async (c) => {
      const { notes } = await readJson(c, importSchema);
      const user = c.get('user');
      // 1つずつは小さくても、まとめると、1日に書ける量を大きく超えることがある。
      const requireRoom = () => limited.requireRoom(db, user);
      return c.json(await importNotes(db, c.get('project'), user.id, notes, requireRoom));
    })
    .get('/export', limited.changing(30), (c) => {
      const leave = limited.startExport(c.get('identity').uid);
      const zip = exportProject(db, c.get('project'), c.get('user').id, leave);
      return c.body(zip, 200, { 'Content-Type': 'application/zip' });
    })
    .get('/notes/:noteId', async (c) =>
      c.json(await getNote(db, c.get('project'), readId(c.req.param('noteId')))),
    )
    .patch('/notes/:noteId', renames, async (c) => {
      const { title, kind } = await readJson(c, updateNoteSchema);
      const project = c.get('project');
      const userId = c.get('user').id;
      const noteId = readId(c.req.param('noteId'));
      if (title !== undefined) await renameNote(db, project, userId, noteId, title);
      if (kind !== undefined) await changeKind(db, project, userId, noteId, kind);
      return c.json(await getNote(db, project, noteId));
    })
    .delete('/notes/:noteId', async (c) => {
      await deleteNote(db, c.get('project'), c.get('user').id, readId(c.req.param('noteId')));
      return c.body(null, 204);
    })
    .post('/notes/:noteId/restore', async (c) =>
      c.json(
        await restoreNote(db, c.get('project'), c.get('user').id, readId(c.req.param('noteId'))),
      ),
    )
    .get('/published-notes', async (c) => c.json(await listPublished(db, c.get('project'))))
    .get('/notes/:noteId/publication-stop', async (c) =>
      c.json(await getStop(db, c.get('project'), readId(c.req.param('noteId')))),
    )
    .put('/notes/:noteId/publication', limited.changing(1), async (c) =>
      c.json(
        await publishNote(db, c.get('project'), c.get('user').id, readId(c.req.param('noteId'))),
      ),
    )
    .delete('/notes/:noteId/publication', async (c) =>
      c.json(
        await unpublishNote(db, c.get('project'), c.get('user').id, readId(c.req.param('noteId'))),
      ),
    )
    .get('/notes/:noteId/markdown', limited.reading, async (c) =>
      c.text(
        await exportNote(db, c.get('project'), c.get('user').id, readId(c.req.param('noteId'))),
      ),
    )
    .get('/chats', async (c) => c.json(await listChats(db, c.get('project'), c.get('user').id)))
    .post('/chats', asksAi, async (c) => {
      const { question } = await readJson(c, chatQuestionSchema);
      return c.json(await askInChat(asking, c.get('project'), c.get('user').id, question), 202);
    })
    .get('/chats/:chatId', async (c) => {
      const chatId = readId(c.req.param('chatId'));
      return c.json(await getChat(db, c.get('project'), c.get('user').id, chatId));
    })
    .post('/chats/:chatId', asksAi, async (c) => {
      const { question } = await readJson(c, chatQuestionSchema);
      const chatId = readId(c.req.param('chatId'));
      const userId = c.get('user').id;
      return c.json(await askInChat(asking, c.get('project'), userId, question, chatId), 202);
    })
    .post('/chats/:chatId/stop', async (c) => {
      const chatId = readId(c.req.param('chatId'));
      await stopAnswering(db, c.get('project'), c.get('user').id, chatId);
      return c.body(null, 204);
    })
    .delete('/chats/:chatId', async (c) => {
      const chatId = readId(c.req.param('chatId'));
      await deleteChat(db, c.get('project'), c.get('user').id, chatId);
      return c.body(null, 204);
    })
    .get('/agents', async (c) => c.json(await listAgents(db, c.get('project'))))
    .get('/notes/:noteId/replies', async (c) =>
      c.json(await listReplies(db, c.get('project'), readId(c.req.param('noteId')))),
    )
    .post('/notes/:noteId/replies', asksAi, async (c) => {
      const { question } = await readJson(c, askSchema);
      const noteId = readId(c.req.param('noteId'));
      const userId = c.get('user').id;
      return c.json(await askForReply(asking, c.get('project'), userId, noteId, question), 202);
    })
    .post('/notes/:noteId/replies/:replyId/stop', async (c) => {
      const noteId = readId(c.req.param('noteId'));
      await stopReply(
        db,
        c.get('project'),
        c.get('user').id,
        noteId,
        readId(c.req.param('replyId')),
      );
      return c.body(null, 204);
    })
    .post('/notes/:noteId/rewrites', asksAi, async (c) => {
      const input = await readJson(c, requestRewriteSchema);
      const noteId = readId(c.req.param('noteId'));
      const userId = c.get('user').id;
      return c.json(await requestRewrite(asking, c.get('project'), userId, noteId, input), 202);
    })
    .get('/notes/:noteId/rewrites/:rewriteId', async (c) => {
      const noteId = readId(c.req.param('noteId'));
      const rewriteId = readId(c.req.param('rewriteId'));
      const userId = c.get('user').id;
      return c.json(await getRewrite(db, c.get('project'), userId, noteId, rewriteId));
    })
    .delete('/notes/:noteId/rewrites/:rewriteId', async (c) => {
      const noteId = readId(c.req.param('noteId'));
      const rewriteId = readId(c.req.param('rewriteId'));
      await dropRewrite(db, c.get('project'), c.get('user').id, noteId, rewriteId);
      return c.body(null, 204);
    })
    .get('/recording-allowance', async (c) =>
      c.json(await recordingAllowance(asking, c.get('user').id)),
    )
    .get('/notes/:noteId/recordings', async (c) => {
      const noteId = readId(c.req.param('noteId'));
      return c.json(await listRecordings(db, c.get('project'), c.get('user').id, noteId));
    })
    .post('/notes/:noteId/recordings', asksAi, async (c) => {
      const input = await readJson(c, startRecordingSchema);
      const noteId = readId(c.req.param('noteId'));
      const userId = c.get('user').id;
      return c.json(await startRecording(asking, c.get('project'), userId, noteId, input), 201);
    })
    .post('/notes/:noteId/recordings/:recordingId/minutes', asksAi, writing, async (c) => {
      const { project, userId, noteId, recordingId } = recordingAt(c);
      return c.json(await requestMinutes(asking, project, userId, noteId, recordingId), 202);
    })
    .post('/notes/:noteId/recordings/:recordingId/stop', async (c) => {
      const { project, userId, noteId, recordingId } = recordingAt(c);
      await stopMinutes(db, project, userId, noteId, recordingId);
      return c.body(null, 204);
    })
    .get('/notes/:noteId/recordings/:recordingId/transcript', limited.reading, async (c) => {
      const { project, noteId, recordingId } = recordingAt(c);
      return c.json(await getTranscript(db, project, noteId, recordingId));
    })
    .get('/notes/:noteId/recordings/:recordingId/audio', async (c) => {
      const { project, noteId, recordingId } = recordingAt(c);
      return c.json(await getAudio(asking, project, noteId, recordingId));
    })
    .post(
      '/notes/:noteId/recordings/:recordingId/questions/:questionId',
      limited.changing(1),
      writing,
      async (c) => {
        const { answer } = await readJson(c, answerQuestionSchema);
        await answerQuestion(db, recordingAt(c), readId(c.req.param('questionId')), answer);
        return c.body(null, 204);
      },
    )
    .put(
      '/notes/:noteId/recordings/:recordingId/speakers/:speaker',
      limited.changing(1),
      writing,
      async (c) => {
        const { name } = await readJson(c, nameSpeakerSchema);
        await nameSpeaker(db, recordingAt(c), Number(c.req.param('speaker')), name);
        return c.body(null, 204);
      },
    )
    .delete('/notes/:noteId/recordings/:recordingId', async (c) => {
      const { project, userId, noteId, recordingId } = recordingAt(c);
      const only = c.req.query('only') === 'audio' ? 'audio' : 'all';
      await eraseRecording(asking, project, userId, noteId, recordingId, only);
      return c.body(null, 204);
    })
    .get('/notes/:noteId/agent', async (c) =>
      c.json(await getAgent(db, c.get('project'), readId(c.req.param('noteId')))),
    )
    .get('/notes/:noteId/agent/check', async (c) =>
      c.json(await findCheck(db, c.get('project'), readId(c.req.param('noteId')))),
    )
    .post('/notes/:noteId/agent/check', asksAi, async (c) => {
      const input = await readJson(c, checkAgentSchema);
      const noteId = readId(c.req.param('noteId'));
      const userId = c.get('user').id;
      return c.json(await requestCheck(asking, c.get('project'), userId, noteId, input), 202);
    })
    .post('/notes/:noteId/agent/approve', asksAi, async (c) => {
      const input = await readJson(c, approveAgentSchema);
      const noteId = readId(c.req.param('noteId'));
      await approveAgent(asking, c.get('project'), c.get('user').id, noteId, input);
      return c.body(null, 204);
    })
    .post('/notes/:noteId/agent/stop', async (c) => {
      await stopAgent(db, c.get('project'), c.get('user').id, readId(c.req.param('noteId')));
      return c.body(null, 204);
    })
    .post('/notes/:noteId/agent/run', asksAi, async (c) => {
      const noteId = readId(c.req.param('noteId'));
      await runAgentNow(asking, c.get('project'), c.get('user').id, noteId);
      return c.body(null, 204);
    })
    .post('/runs/:runId/undo', limited.changing(5), async (c) =>
      c.json(await undoRun(db, c.get('project'), c.get('user').id, readId(c.req.param('runId')))),
    )
    .get('/provisional-notes', async (c) => c.json(await listProvisional(db, c.get('project'))))
    .get('/notes/:noteId/origin', async (c) =>
      c.json(await getOrigin(db, c.get('project'), readId(c.req.param('noteId')))),
    )
    .post('/notes/:noteId/keep', async (c) =>
      c.json(await keepNote(db, c.get('project'), c.get('user').id, readId(c.req.param('noteId')))),
    )
    .get('/notes/:noteId/suggestions', async (c) =>
      c.json(await listSuggestions(db, c.get('project'), readId(c.req.param('noteId')))),
    )
    .post('/notes/:noteId/suggestions/:suggestionId', async (c) => {
      const { accept } = await readJson(c, decideSuggestionSchema);
      const noteId = readId(c.req.param('noteId'));
      const suggestionId = readId(c.req.param('suggestionId'));
      await decideSuggestion(db, c.get('project'), c.get('user').id, noteId, suggestionId, accept);
      return c.body(null, 204);
    })
    .get('/notes/:noteId/versions', limited.reading, rechecking, async (c) =>
      c.json(await listVersions(db, c.get('project'), readId(c.req.param('noteId')))),
    )
    .get('/notes/:noteId/versions/:versionId', limited.reading, rechecking, async (c) => {
      const noteId = readId(c.req.param('noteId'));
      const versionId = readId(c.req.param('versionId'));
      return c.json(await getVersion(db, c.get('project'), noteId, versionId));
    })
    .post('/notes/:noteId/versions/:versionId/restore', limited.changing(5), writing, async (c) => {
      const noteId = readId(c.req.param('noteId'));
      const versionId = readId(c.req.param('versionId'));
      await restoreVersion(db, c.get('project'), c.get('user').id, noteId, versionId);
      return c.body(null, 204);
    });
}

const recordingAt = (c: Context) => ({
  project: c.get('project') as ProjectSummary,
  userId: (c.get('user') as User).id,
  noteId: readId(c.req.param('noteId') ?? ''),
  recordingId: readId(c.req.param('recordingId') ?? ''),
});

async function readJson<T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> {
  const value: unknown = await c.req.json().catch((error: unknown) => {
    if (error instanceof AppError) throw error;
    throw new AppError('bad_request', '送られた内容を読み取れません');
  });
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new AppError('bad_request', result.error.issues[0]?.message ?? '入力を確かめてください');
}

const skipSchema = z.coerce.number().int().min(0).max(10_000).catch(0);
const readSkip = (c: Context) => skipSchema.parse(c.req.query('skip'));

function readDay(c: Context, name: string): string | undefined {
  const day = c.req.query(name);
  if (day !== undefined && !isDay(day)) throw new AppError('bad_request', '日付を読み取れません');
  return day;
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

function readId(value: string): string {
  const result = z.uuid().safeParse(value);
  if (!result.success) throw new AppError('not_found', '見つかりません');
  return result.data;
}

function respondWithError(c: Context, error: unknown): Response {
  const known = error instanceof AppError;
  if (!known) {
    log.error(
      { err: error, method: c.req.method, path: c.req.path, trace: c.req.header('traceparent') },
      '処理に失敗しました',
    );
  }
  const shown = known
    ? error
    : new AppError(
        'internal',
        'サーバーで問題が起きました。少し待ってから、もう一度試してください',
      );
  const body: ErrorBody = { error: { code: shown.code, message: shown.message } };
  if (shown.retryAfterMs !== undefined) {
    c.header('Retry-After', String(Math.ceil(shown.retryAfterMs / 1000)));
  }
  return c.json(body, shown.status);
}

/** filesは、画面がファイルの中身を直接やりとりする相手。 */
function securityHeaders(env: ServerEnv, files: string | null) {
  const authOrigin = `https://${env.AUTH_DOMAIN}`;
  const local = env.AUTH_EMULATOR_URL ? [env.AUTH_EMULATOR_URL] : [];
  const storage = files ? [files] : [];
  return {
    contentSecurityPolicy: {
      defaultSrc: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      scriptSrc: ["'self'", 'https://apis.google.com'],
      styleSrc: ["'self'"],
      // 本文に貼られた画像は、どこにあるか決められない。httpsだけを許す。
      imgSrc: ["'self'", 'data:', 'https:'],
      fontSrc: ["'self'"],
      manifestSrc: ["'self'"],
      connectSrc: [
        "'self'",
        'https://identitytoolkit.googleapis.com',
        'https://securetoken.googleapis.com',
        new URL(env.SYNC_URL).origin,
        ...storage,
        ...local,
      ],
      // blob:は、選んだ録音の長さを、送る前に画面で読むため。
      mediaSrc: ["'self'", 'blob:', ...storage],
      frameSrc: [authOrigin, ...local],
    },
    // ログインの小窓と話せるようにしつつ、ほかのサイトからは切り離す。
    crossOriginOpenerPolicy: 'same-origin-allow-popups',
    referrerPolicy: 'strict-origin-when-cross-origin',
    strictTransportSecurity:
      env.NODE_ENV === 'production' ? 'max-age=31536000; includeSubDomains' : false,
    xFrameOptions: 'DENY',
  } satisfies Parameters<typeof secureHeaders>[0];
}
